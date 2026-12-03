// apps/worker/src/workers/agent-run/agentRunProposalExpiry.ts
//
// Closes agent work that has waited for a review for more than 14 days.
//
// A run waiting for review ("proposal_ready") counts toward its owner's three agent
// slots, and nothing closed it by age. Its Inbox card already expires after 14 days
// ("Review item expired"), so the card went stale while the slot stayed taken: in
// December 2026 seven runs from August and September were still holding slots, and
// one account could start no agents at all. This keeps the run in step with its card.
//
// Nothing the agent proposed was ever applied, so closing the run changes no project.

import { supabase } from '../../lib/supabase';

/** Same age the Inbox uses for an agent run's review card (inbox-index.ts). */
export const UNREVIEWED_PROPOSAL_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
export const UNREVIEWED_PROPOSAL_EXPIRED_ERROR =
	'expired: waited 14 days for a review, so it was closed without applying anything';
const EXPIRY_BATCH = 200;

export async function expireUnreviewedProposals(
	now: Date = new Date()
): Promise<{ expired: number; error?: string }> {
	const cutoff = new Date(now.getTime() - UNREVIEWED_PROPOSAL_MAX_AGE_MS).toISOString();
	const { data: due, error: readError } = await supabase
		.from('agent_runs')
		.select('id')
		.eq('status', 'proposal_ready')
		// Mid-approval runs are left alone; the stranded sweep owns those.
		.is('commit_started_at', null)
		.lt('created_at', cutoff)
		.order('created_at')
		.limit(EXPIRY_BATCH);
	if (readError) return { expired: 0, error: readError.message };
	const ids = (due ?? []).map((row) => row.id);
	if (ids.length === 0) return { expired: 0 };

	const { data, error } = await supabase
		.from('agent_runs')
		.update({
			status: 'cancelled',
			error: UNREVIEWED_PROPOSAL_EXPIRED_ERROR,
			completed_at: now.toISOString()
		})
		.in('id', ids)
		// Re-checked in the write itself: a review that lands in between wins.
		.eq('status', 'proposal_ready')
		.is('commit_started_at', null)
		.select('id');
	if (error) return { expired: 0, error: error.message };
	return { expired: (data ?? []).length };
}
