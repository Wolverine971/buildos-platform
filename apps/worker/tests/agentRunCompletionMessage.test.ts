// apps/worker/tests/agentRunCompletionMessage.test.ts
// The line a finished run posts back into the chat that started it.
import { expect, it, vi } from 'vitest';
import type { AgentRunRow } from '../src/workers/agent-run/agentRunLifecycle';

vi.mock('../src/lib/supabase', () => ({ supabase: {} }));

const { buildCompletionMessageContent } = await import('../src/workers/agent-run/agentRunJournal');

const run = { label: 'Weekly site check', project_id: null } as unknown as AgentRunRow;

it('says staged changes wait for approval, in plain words', () => {
	const text = buildCompletionMessageContent(run, 'proposal_ready' as AgentRunRow['status'], {
		summary: 'Page title: Example Domain'
	});
	expect(text.split('\n')[0]).toBe(
		'🤖 Agent **Weekly site check** finished. Its changes wait for your approval.'
	);
	expect(text).not.toContain('proposal_ready');
	expect(text).not.toContain('—');
});
