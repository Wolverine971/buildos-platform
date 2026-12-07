// apps/web/src/lib/components/live-work/open-live-work.ts
//
// Opening a live card takes the viewer one zoom level deeper: a background agent
// opens its run detail (steps, Stop, review), a chat opens that conversation, a
// scheduled job opens its editor in the AI Inbox (Automations), where it can be
// changed or switched off, and an outside agent (Claude Code, Codex) opens its
// session: what it said, read and changed (AgentSessionHost). A project review that
// found things opens the AI Inbox on Suggestions, where they wait (all projects' together);
// BuildOS's helpers that worked on one item open that item instead (the card's `item`).
import type { LiveWorkCard } from '$lib/types/live-work';
import { openAgentRunCard } from '$lib/services/agent-run-notification.bridge';

/**
 * `projects`: every project the same agent is working in right now, so its session
 * view can switch between them (an outside agent only).
 */
export function openLiveWorkCard(
	card: LiveWorkCard,
	projects: ReadonlyArray<{ id: string; name: string }> = []
): void {
	const open = card.open;
	if (!open) return;
	if (open.kind === 'agent_run') {
		void openAgentRunCard(open.runId);
		return;
	}
	if (open.kind === 'agent_session') {
		window.dispatchEvent(
			new CustomEvent('buildos:open-agent-session', {
				detail: { projectId: open.projectId, agentId: open.agentId, projects }
			})
		);
		return;
	}
	if (open.kind === 'suggestions') {
		window.dispatchEvent(
			new CustomEvent('buildos:open-ai-inbox', { detail: { section: 'suggestions' } })
		);
		return;
	}
	if (open.kind === 'scheduled_job') {
		window.dispatchEvent(
			new CustomEvent('buildos:open-ai-inbox', {
				detail: { section: 'automations', operativeId: open.jobId }
			})
		);
		return;
	}
	window.dispatchEvent(
		new CustomEvent('buildos:open-agent-chat', {
			detail: {
				sessionId: open.sessionId,
				contextType: 'project',
				projectId: card.projectId
			}
		})
	);
}
