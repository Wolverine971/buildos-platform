// apps/web/src/lib/components/agent/agent-chat-shell-router.svelte.test.ts
// @vitest-environment jsdom
// (jsdom => client-compiled runes, so $derived memoization and effects behave as in the app)
import { flushSync } from 'svelte';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
import {
	createAgentChatShellRouter,
	type AgentChatShellRouter,
	type AgentChatShellRouterDeps
} from './agent-chat-shell-router.svelte';

function createHarness(
	overrides: Partial<AgentChatShellRouterDeps> & { isStreaming?: boolean } = {}
) {
	let router!: AgentChatShellRouter;
	let isStreaming = overrides.isStreaming ?? false;
	const resetConversation = vi.fn((options?: { preserveContext?: boolean }) => {
		router.resetConversationState(options);
	});
	const clearMessages = vi.fn();
	const stopVoice = vi.fn();
	const logFocusActivity = vi.fn();
	router = createAgentChatShellRouter({
		resetConversation,
		clearMessages,
		stopVoice,
		isStreaming: () => isStreaming,
		logFocusActivity,
		...overrides
	});

	return {
		router,
		resetConversation,
		clearMessages,
		stopVoice,
		logFocusActivity,
		setStreaming(value: boolean) {
			isStreaming = value;
		}
	};
}

describe('AgentChatShellRouter', () => {
	const documentFocus: ProjectFocus = {
		focusType: 'document',
		focusEntityId: 'doc-1',
		focusEntityName: 'Launch notes',
		projectId: 'project-1',
		projectName: 'Launch'
	};

	it('keeps entity context visible after session and title events', () => {
		const { router } = createHarness();
		router.hydrateFromSession({
			contextType: 'project',
			entityId: 'project-1',
			label: 'Launch',
			projectFocus: documentFocus
		});
		router.hydrateSessionEvent({
			contextType: 'project',
			entityId: 'project-1',
			sessionTitle: 'Brainstorming next steps'
		});
		expect(router.displayContextLabel).toBe('Launch notes (Launch)');
		expect(router.resolvedProjectFocus).toEqual(documentFocus);

		router.handleFocusClear();
		expect(router.displayContextLabel).toBe('Launch');
		expect(router.resolvedProjectFocus).toMatchObject({
			focusType: 'project-wide',
			focusEntityId: null,
			projectName: 'Launch'
		});
	});

	it('applies a modal launch focus once so changing it does not reset the conversation', () => {
		const { router, resetConversation } = createHarness();
		router.initializeFromProjectFocus(documentFocus);
		expect(router.displayContextLabel).toBe('Launch notes (Launch)');
		router.handleFocusClear();
		router.initializeFromProjectFocus({ ...documentFocus, focusEntityName: 'Renamed notes' });
		expect(resetConversation).toHaveBeenCalledTimes(1);
		expect(router.resolvedProjectFocus?.focusType).toBe('project-wide');

		router.resetInitialProjectFocus();
		router.initializeFromProjectFocus(documentFocus);
		expect(resetConversation).toHaveBeenCalledTimes(2);
		expect(router.resolvedProjectFocus).toEqual(documentFocus);
	});

	it('routes a project context selection through the project action selector', () => {
		const h = createHarness();

		h.router.handleContextSelect({
			contextType: 'project',
			entityId: 'project-1',
			label: 'Project One'
		});

		expect(h.resetConversation).toHaveBeenCalledWith();
		expect(h.router.selectedContextType).toBe('project');
		expect(h.router.selectedEntityId).toBe('project-1');
		expect(h.router.selectedContextLabel).toBe('Project One');
		expect(h.router.projectFocus).toMatchObject({
			focusType: 'project-wide',
			projectId: 'project-1',
			projectName: 'Project One'
		});
		expect(h.router.showContextSelection).toBe(false);
		expect(h.router.showProjectActionSelector).toBe(true);
	});

	it('focus selection from the project action selector enters focused project chat', () => {
		const h = createHarness();
		const focus: ProjectFocus = {
			focusType: 'task',
			projectId: 'project-1',
			projectName: 'Project One',
			focusEntityId: 'task-1',
			focusEntityName: 'Launch task'
		};
		h.router.showProjectActionSelector = true;

		h.router.handleFocusSelection(focus);

		expect(h.logFocusActivity).toHaveBeenCalledWith('Focus updated', focus);
		expect(h.clearMessages).toHaveBeenCalledTimes(1);
		expect(h.router.selectedContextType).toBe('project');
		expect(h.router.selectedContextLabel).toBe('Project One');
		expect(h.router.showProjectActionSelector).toBe(false);
		expect(h.router.showFocusSelector).toBe(false);
		expect(h.router.showContextSelection).toBe(false);
	});

	describe('Back goes up exactly one step', () => {
		const taskFocus: ProjectFocus = {
			focusType: 'task',
			projectId: 'project-1',
			projectName: 'Project One',
			focusEntityId: 'task-1',
			focusEntityName: 'Launch task'
		};

		it('from a project to the start screen, showing where that project sits', () => {
			const revealProject = vi.fn();
			const h = createHarness();
			h.router.contextSelectionRef = { revealProject };
			h.router.handleContextSelect({
				contextType: 'project',
				entityId: 'project-1',
				label: 'Project One'
			});
			expect(h.router.upOneStep()).toEqual({ to: 'start', revealProjectId: 'project-1' });

			h.router.handleBackNavigation();
			expect(h.router.showContextSelection).toBe(true);
			expect(h.router.showProjectActionSelector).toBe(false);
			expect(revealProject).toHaveBeenCalledWith('project-1');
		});

		it('from an empty chat about one task to its project, not the start screen', () => {
			const h = createHarness({ hasMessages: () => false });
			h.router.handleContextSelect({
				contextType: 'project',
				entityId: 'project-1',
				label: 'Project One'
			});
			h.router.handleFocusSelection(taskFocus);
			expect(h.router.upOneStep()).toEqual({
				to: 'project',
				projectId: 'project-1',
				projectName: 'Project One'
			});

			h.router.handleBackNavigation();
			expect(h.router.showContextSelection).toBe(false);
			expect(h.router.showProjectActionSelector).toBe(true);
			expect(h.router.selectedEntityId).toBe('project-1');
			expect(h.router.resolvedProjectFocus?.focusType).toBe('project-wide');
		});

		it('from an empty person chat to the people list', () => {
			const openPeople = vi.fn();
			const h = createHarness({ hasMessages: () => false });
			h.router.contextSelectionRef = { openPeople };
			h.router.initializeFromKnowledgeFocus({
				entity_id: 'k-1',
				name: 'Maya Chen',
				kind: 'person'
			} as never);
			expect(h.router.upOneStep()).toEqual({ to: 'people' });

			h.router.handleBackNavigation();
			expect(h.router.showContextSelection).toBe(true);
			expect(openPeople).toHaveBeenCalled();
		});

		it('never empties a chat that has a conversation; only an open picker closes', () => {
			const h = createHarness({ hasMessages: () => true });
			h.router.hydrateFromSession({
				contextType: 'project',
				entityId: 'project-1',
				label: 'Project One',
				projectFocus: taskFocus
			});
			expect(h.router.upOneStep()).toBeNull();
			h.router.handleBackNavigation();
			expect(h.resetConversation).not.toHaveBeenCalled();

			h.router.openFocusSelector();
			expect(h.router.upOneStep()).toEqual({ to: 'close-picker' });
			h.router.handleBackNavigation();
			expect(h.router.showFocusSelector).toBe(false);
			expect(h.resetConversation).not.toHaveBeenCalled();
		});

		it('has nowhere to go from the start screen itself', () => {
			const h = createHarness();
			expect(h.router.upOneStep()).toBeNull();
			h.router.contextSelectionView = 'knowledge-selection';
			expect(h.router.upOneStep()).toEqual({ to: 'start' });
		});

		it('still leads back to the start from a saved chat that failed to load', () => {
			const h = createHarness({ hasMessages: () => false });
			h.router.showContextSelection = false;
			expect(h.router.selectedContextType).toBeNull();
			expect(h.router.upOneStep()).toEqual({ to: 'start' });
		});
	});

	it('memoizes derived focus views for reactive readers until their inputs change', () => {
		const h = createHarness();
		h.router.setDirectContext({
			contextType: 'project',
			entityId: 'project-1',
			label: 'Project One',
			projectFocus: null
		});

		let reads: Array<ProjectFocus | null> = [];
		const dispose = $effect.root(() => {
			$effect(() => {
				// Two reads in one reactive pass (header + composer do this).
				reads = [h.router.resolvedProjectFocus, h.router.resolvedProjectFocus];
			});
		});

		try {
			flushSync();
			const [first, second] = reads;
			expect(first).toMatchObject({ focusType: 'project-wide', projectId: 'project-1' });
			// Same identity: computed once, not rebuilt per access.
			expect(second).toBe(first);

			h.router.selectedEntityId = 'project-2';
			flushSync();
			expect(reads[0]).not.toBe(first);
			expect(reads[0]?.projectId).toBe('project-2');
			expect(reads[1]).toBe(reads[0]);

			h.router.selectedContextType = null;
			flushSync();
			expect(reads[0]).toBeNull();
			expect(h.router.displayContextLabel).toBe('Select a focus to begin');
		} finally {
			dispose();
		}
	});
});
