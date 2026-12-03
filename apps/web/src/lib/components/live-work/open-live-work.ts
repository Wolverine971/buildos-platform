// apps/web/src/lib/components/live-work/open-live-work.ts
//
// Opening a live card takes the viewer one zoom level deeper: a background agent
// opens its run detail (steps, Stop, review), a chat opens that conversation.
import type { LiveWorkCard } from '$lib/types/live-work';
import { openAgentRunCard } from '$lib/services/agent-run-notification.bridge';

export function openLiveWorkCard(card: LiveWorkCard): void {
	const open = card.open;
	if (!open) return;
	if (open.kind === 'agent_run') {
		void openAgentRunCard(open.runId);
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
