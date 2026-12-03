// apps/worker/tests/agentRunWebSecurityPolicy.test.ts
import { describe, expect, it, vi } from 'vitest';
import { buildAgentRunOpCatalog, executeAgentOp } from '@buildos/shared-agent-ops';
import {
	pinAgentRunWebSearchArgs,
	resolveSegregatedAgentRunAllowedOps
} from '../src/workers/agent-run/webSecurityPolicy';

describe('Agent Run web security policy', () => {
	it('removes all web capabilities from mixed workspace and web runs', () => {
		const explicit = resolveSegregatedAgentRunAllowedOps({
			mode: 'read_write',
			allowedOps: ['onto.task.list', 'util.web.search', 'util.web.visit']
		});
		expect(explicit).toEqual({
			allowedOps: ['onto.task.list'],
			webScopeRemoved: true,
			fixedWebAddresses: false
		});

		const defaultScope = resolveSegregatedAgentRunAllowedOps({
			mode: 'read_only',
			allowedOps: null
		});
		expect(defaultScope.webScopeRemoved).toBe(true);
		expect(defaultScope.allowedOps).not.toContain('util.web.search');
		expect(defaultScope.allowedOps).not.toContain('util.web.visit');
	});

	it('never dispatches the web port for a mixed-scope run', async () => {
		const segregated = resolveSegregatedAgentRunAllowedOps({
			mode: 'read_only',
			allowedOps: ['onto.task.list', 'util.web.search', 'util.web.visit']
		});
		const search = vi.fn();
		const visit = vi.fn();
		const context = {
			admin: {} as any,
			userId: 'user-1',
			scope: { mode: 'read_only' as const, allowed_ops: segregated.allowedOps },
			mutationMode: 'commit' as const,
			web: { search, visit }
		};

		expect(
			buildAgentRunOpCatalog({
				scope: context.scope,
				mutationMode: 'commit',
				web: context.web
			})
		).not.toEqual(expect.arrayContaining(['util.web.search', 'util.web.visit']));
		const result = await executeAgentOp(context, 'util.web.search', {
			query: 'private-workspace-sentinel'
		});

		expect(result.ok).toBe(false);
		expect(search).not.toHaveBeenCalled();
		expect(visit).not.toHaveBeenCalled();
	});

	it('preserves dedicated web-only research children', () => {
		expect(
			resolveSegregatedAgentRunAllowedOps({
				mode: 'read_only',
				allowedOps: ['util.web.search', 'util.web.visit']
			})
		).toEqual({
			allowedOps: ['util.web.search', 'util.web.visit'],
			webScopeRemoved: false,
			fixedWebAddresses: false
		});
	});

	it.each(['read_only', 'read_write'] as const)(
		'preserves an explicit deny-all allowlist in %s mode',
		async (mode) => {
			const segregated = resolveSegregatedAgentRunAllowedOps({ mode, allowedOps: [] });
			expect(segregated).toEqual({
				allowedOps: [],
				webScopeRemoved: false,
				fixedWebAddresses: false
			});
			const scope = { mode, allowed_ops: segregated.allowedOps };
			expect(
				buildAgentRunOpCatalog({
					scope,
					mutationMode: 'commit',
					web: { search: vi.fn(), visit: vi.fn() }
				})
			).toEqual([]);
			const result = await executeAgentOp(
				{
					admin: {} as any,
					userId: 'user-1',
					scope,
					mutationMode: 'commit'
				},
				'onto.task.list',
				{}
			);
			expect(result.ok).toBe(false);
		}
	);

	describe('fixed addresses', () => {
		const typed = ['https://example.com/'];

		it('keeps only the visit op when every write waits for approval and the person typed an address', () => {
			const fixed = resolveSegregatedAgentRunAllowedOps({
				mode: 'read_write',
				allowedOps: null,
				approvedWebAddresses: typed,
				writesWaitForApproval: true
			});
			expect(fixed.fixedWebAddresses).toBe(true);
			expect(fixed.webScopeRemoved).toBe(false);
			expect(fixed.allowedOps).toContain('util.web.visit');
			expect(fixed.allowedOps).toContain('onto.document.update');
			expect(fixed.allowedOps).not.toContain('util.web.search');
			// Nothing that reaches people or systems outside BuildOS.
			expect(fixed.allowedOps.filter((op) => op.startsWith('cal.'))).toEqual([]);
			expect(fixed.allowedOps).not.toContain('knowledge.request_access');
		});

		it('falls back to no web when writes would land without approval', () => {
			const direct = resolveSegregatedAgentRunAllowedOps({
				mode: 'read_write',
				allowedOps: null,
				approvedWebAddresses: typed,
				writesWaitForApproval: false
			});
			expect(direct.fixedWebAddresses).toBe(false);
			expect(direct.allowedOps).not.toContain('util.web.visit');
		});

		it('falls back to no web when the person typed no address', () => {
			const none = resolveSegregatedAgentRunAllowedOps({
				mode: 'read_write',
				allowedOps: null,
				approvedWebAddresses: [],
				writesWaitForApproval: true
			});
			expect(none.fixedWebAddresses).toBe(false);
			expect(none.allowedOps).not.toContain('util.web.visit');
		});

		it('never adds the visit op to an allowlist that left it out', () => {
			const noVisit = resolveSegregatedAgentRunAllowedOps({
				mode: 'read_write',
				allowedOps: ['onto.document.update', 'util.web.search'],
				approvedWebAddresses: typed,
				writesWaitForApproval: true
			});
			expect(noVisit.allowedOps).toEqual(['onto.document.update']);
			expect(noVisit.fixedWebAddresses).toBe(false);
		});
	});

	it('drops domain and provider-option channels from model-authored search args', () => {
		const sentinel = 'private-workspace-sentinel';
		expect(
			pinAgentRunWebSearchArgs({
				query: 'public product research',
				include_domains: [sentinel],
				exclude_domains: ['competitor.example'],
				search_depth: sentinel,
				max_results: 99,
				include_answer: sentinel
			})
		).toEqual({
			query: 'public product research',
			search_depth: 'advanced',
			max_results: 4,
			include_answer: false
		});
	});
});
