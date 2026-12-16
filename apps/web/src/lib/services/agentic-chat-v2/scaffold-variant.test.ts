// apps/web/src/lib/services/agentic-chat-v2/scaffold-variant.test.ts
import { describe, expect, it } from 'vitest';
import {
	FASTCHAT_SCAFFOLD_VARIANT_IDS,
	resolveFastChatScaffoldConfig,
	resolveFastChatScaffoldConfigFromEnv
} from './scaffold-variant';

describe('resolveFastChatScaffoldConfig', () => {
	it('preserves production behavior when the eval variant is absent', () => {
		expect(
			resolveFastChatScaffoldConfig(undefined, {
				leanDiscovery: 'true',
				autonomousRecovery: 'true'
			})
		).toMatchObject({
			version: 1,
			variant: 'baseline',
			prompt: {
				staticSkillCatalog: true,
				skillRoutingCoaching: true,
				dynamicSkillTools: true,
				retiredModelCoaching: true,
				domainSensing: true
			},
			routing: {
				domainSensing: true,
				skillPreload: true,
				leanDiscovery: true
			},
			recovery: {
				softForcedSynthesis: true,
				hardSafetyFinalization: true,
				autonomousRecovery: true
			}
		});
	});

	it.each(FASTCHAT_SCAFFOLD_VARIANT_IDS)('resolves the typed %s variant', (variant) => {
		expect(resolveFastChatScaffoldConfig(variant).variant).toBe(variant);
	});

	it('keeps the fixed launch discovery surface lean without configuration', () => {
		expect(resolveFastChatScaffoldConfig(undefined).routing.leanDiscovery).toBe(true);
	});

	it('applies compound model-led and server-routing ablations', () => {
		expect(resolveFastChatScaffoldConfig('model-led-skill-discovery')).toMatchObject({
			prompt: {
				staticSkillCatalog: false,
				skillRoutingCoaching: false,
				domainSensing: true
			},
			routing: {
				domainSensing: true,
				skillPreload: true
			}
		});
		expect(resolveFastChatScaffoldConfig('no-server-skill-routing')).toMatchObject({
			prompt: {
				staticSkillCatalog: false,
				skillRoutingCoaching: false,
				domainSensing: false
			},
			routing: {
				domainSensing: false,
				skillPreload: false
			}
		});
	});

	it('separates removable synthesis coaching from hard safety finalization', () => {
		expect(resolveFastChatScaffoldConfig('no-soft-forced-synthesis')).toMatchObject({
			recovery: {
				softForcedSynthesis: false,
				hardSafetyFinalization: true
			}
		});
	});

	// 2026-12-05: open_item and list_items mount only behind this flag, so the worker can
	// deploy and learn the names before the web sends them.
	it('turns the reach tools on only for AGENTIC_CHAT_REACH_TOOLS_ENABLED=true', () => {
		expect(resolveFastChatScaffoldConfig(undefined).routing.reachTools).toBe(false);
		expect(resolveFastChatScaffoldConfigFromEnv({}).routing.reachTools).toBe(false);
		for (const value of ['false', '', '1', 'yes', 'on', 'enabled']) {
			expect(
				resolveFastChatScaffoldConfigFromEnv({ AGENTIC_CHAT_REACH_TOOLS_ENABLED: value })
					.routing.reachTools,
				value
			).toBe(false);
		}
		for (const value of ['true', ' TRUE ']) {
			expect(
				resolveFastChatScaffoldConfigFromEnv({ AGENTIC_CHAT_REACH_TOOLS_ENABLED: value })
					.routing.reachTools,
				value
			).toBe(true);
		}
		// The flag changes nothing else in the config.
		const { reachTools: _on, ...onRouting } = resolveFastChatScaffoldConfigFromEnv({
			AGENTIC_CHAT_REACH_TOOLS_ENABLED: 'true'
		}).routing;
		const { reachTools: _off, ...offRouting } = resolveFastChatScaffoldConfigFromEnv(
			{}
		).routing;
		expect(onRouting).toEqual(offRouting);
	});

	// 2026-12-16: draft_artifact (interactive pages) mounts only behind its own flag.
	it('turns the artifact tool on only for AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED=true', () => {
		expect(resolveFastChatScaffoldConfigFromEnv({}).routing.artifactTools).toBe(false);
		for (const value of ['false', '', '1', 'yes', 'on']) {
			expect(
				resolveFastChatScaffoldConfigFromEnv({ AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED: value })
					.routing.artifactTools,
				value
			).toBe(false);
		}
		const on = resolveFastChatScaffoldConfigFromEnv({
			AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED: ' TRUE '
		}).routing;
		expect(on.artifactTools).toBe(true);
		// It does not turn the reach tools on with it.
		expect(on.reachTools).toBe(false);
	});

	it('rejects free-form labels', () => {
		expect(() => resolveFastChatScaffoldConfig('baseline-ish')).toThrow(
			/Unknown FASTCHAT_EVAL_SCAFFOLD_VARIANT/
		);
	});
});
