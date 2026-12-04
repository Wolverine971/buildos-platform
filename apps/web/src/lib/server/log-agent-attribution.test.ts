// apps/web/src/lib/server/log-agent-attribution.test.ts
import { describe, expect, it } from 'vitest';
import { describeAgentCaller, logSourceLabel } from './log-agent-attribution';

const DJ = 'user-dj';
const PHIL = 'user-phil';

describe('describeAgentCaller', () => {
	it('names a local Codex key with its connection name, as the viewer’s own', () => {
		const agent = describeAgentCaller(
			{
				id: 'c1',
				user_id: DJ,
				provider: 'codex-cli',
				caller_key: 'codex-cli:local:codex-all-projects',
				metadata: { installation_name: 'Codex-all-projects' }
			},
			{ ownerName: 'DJ Wayne', viewerUserId: DJ }
		);
		expect(agent.kind).toBe('Codex');
		expect(agent.connectionName).toBe('Codex-all-projects');
		expect(agent.label).toBe('Your Codex (Codex-all-projects)');
	});

	it('uses the OAuth client name and skips a connection name that repeats it', () => {
		const agent = describeAgentCaller(
			{
				id: 'c2',
				user_id: DJ,
				provider: 'claude',
				caller_key: 'oauth:https://claude.ai/oauth/claude-code-client-metadata',
				metadata: { client_name: 'Claude Code', installation_name: 'Claude Code' }
			},
			{ ownerName: 'DJ Wayne', viewerUserId: PHIL }
		);
		expect(agent.label).toBe("DJ Wayne's Claude Code");
		expect(agent.connectionName).toBeNull();
	});

	it('reads a remote MCP Codex connection as Codex, owned by someone else', () => {
		const agent = describeAgentCaller(
			{
				id: 'c3',
				user_id: PHIL,
				provider: 'remote_mcp',
				caller_key: 'oauth:bo_cl_abc',
				metadata: { client_name: 'Codex', installation_name: 'Codex' }
			},
			{ ownerName: 'Phil Velayo', viewerUserId: DJ }
		);
		expect(agent.label).toBe("Phil Velayo's Codex");
		expect(agent.ownerIsViewer).toBe(false);
	});

	it('handles owner names ending in s, and unknown owners', () => {
		const caller = {
			id: 'c4',
			user_id: 'user-x',
			provider: 'openclaw',
			caller_key: 'openclaw:workspace:cadre-claude',
			metadata: { installation_name: 'cadre-claude' }
		};
		expect(describeAgentCaller(caller, { ownerName: 'Jon Bumpus' }).label).toBe(
			"Jon Bumpus' OpenClaw (cadre-claude)"
		);
		expect(describeAgentCaller(caller, { ownerName: null }).label).toBe(
			"Someone's OpenClaw (cadre-claude)"
		);
	});
});

describe('describeAgentCaller with a custom key', () => {
	it('calls a key with no product name an agent and shows the name its owner gave it', () => {
		const agent = describeAgentCaller(
			{
				id: 'c5',
				user_id: DJ,
				provider: 'codex-9takes-update',
				caller_key: 'codex-9takes-update:installation:codex-9takes-update',
				metadata: { installation_name: 'Codex 9takes Update' }
			},
			{ ownerName: 'DJ Wayne', viewerUserId: DJ }
		);
		expect(agent.label).toBe('Your agent (Codex 9takes Update)');
	});
});

describe('logSourceLabel', () => {
	it('credits BuildOS for a filing, even when a chat made the item', () => {
		expect(logSourceLabel({ change_source: 'link_filer', chat_session_id: 'chat-1' })).toBe(
			'BuildOS'
		);
	});

	it('calls a gateway write from BuildOS chat what it is', () => {
		expect(logSourceLabel({ change_source: 'agent_call', chat_session_id: 'chat-1' })).toBe(
			'BuildOS chat'
		);
	});

	it('adds nothing when an outside agent is already named', () => {
		expect(
			logSourceLabel({ change_source: 'agent_call', external_agent_caller_id: 'c1' })
		).toBeNull();
	});

	it('admits when the agent was not recorded', () => {
		expect(logSourceLabel({ change_source: 'agent_call' })).toBe('an unnamed agent');
	});

	it('leaves ordinary edits alone', () => {
		expect(logSourceLabel({ change_source: 'form' })).toBeNull();
		expect(logSourceLabel({ change_source: 'api' })).toBeNull();
	});
});
