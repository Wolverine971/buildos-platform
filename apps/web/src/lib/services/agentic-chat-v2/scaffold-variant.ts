// apps/web/src/lib/services/agentic-chat-v2/scaffold-variant.ts
import type { LitePromptScaffoldOptions } from '$lib/services/agentic-chat-lite/prompt';

export const FASTCHAT_SCAFFOLD_VARIANT_IDS = [
	'baseline',
	'lean-discovery',
	'no-static-catalog',
	'no-retired-model-coaching',
	'model-led-skill-discovery',
	'no-server-skill-routing',
	'no-soft-forced-synthesis',
	'no-autonomous-recovery',
	'no-situational-rules'
] as const;

export type FastChatScaffoldVariant = (typeof FASTCHAT_SCAFFOLD_VARIANT_IDS)[number];

export type FastChatScaffoldConfig = {
	version: 1;
	variant: FastChatScaffoldVariant;
	prompt: Required<LitePromptScaffoldOptions>;
	routing: {
		domainSensing: boolean;
		skillPreload: boolean;
		leanDiscovery: boolean;
		/**
		 * AGENTIC_CHAT_REACH_TOOLS_ENABLED: mount open_item and list_items (and keep the
		 * cross-project search in project chats). Off unless the value is exactly 'true', so
		 * the worker can deploy and learn the names before the web sends them. Prepare and
		 * prewarm both read it from here, so prepared prompts agree with live turns.
		 */
		reachTools: boolean;
		/**
		 * AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED: mount draft_artifact in project chats, so chat
		 * can make interactive pages (artifacts). Off unless the value is exactly 'true', for
		 * the same reason as the reach flag: the worker deploys first.
		 */
		artifactTools: boolean;
	};
	recovery: {
		softForcedSynthesis: boolean;
		hardSafetyFinalization: true;
		autonomousRecovery: boolean;
	};
};

export type FastChatScaffoldEnvironment = {
	leanDiscovery?: string;
	autonomousRecovery?: string;
	reachTools?: string;
	artifactTools?: string;
};

const VARIANT_IDS = new Set<string>(FASTCHAT_SCAFFOLD_VARIANT_IDS);

function parseBooleanFlag(value: string | undefined, fallback: boolean): boolean {
	if (!value) return fallback;
	const normalized = value.trim().toLowerCase();
	if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
	if (['0', 'false', 'no', 'off'].includes(normalized)) return false;
	return fallback;
}

function parseVariant(value: string | null | undefined): FastChatScaffoldVariant {
	const normalized = value?.trim() || 'baseline';
	if (VARIANT_IDS.has(normalized)) {
		return normalized as FastChatScaffoldVariant;
	}
	throw new Error(
		`Unknown FASTCHAT_EVAL_SCAFFOLD_VARIANT "${normalized}". Expected one of: ${FASTCHAT_SCAFFOLD_VARIANT_IDS.join(', ')}.`
	);
}

export function resolveFastChatScaffoldConfig(
	value: string | null | undefined,
	environment: FastChatScaffoldEnvironment = {}
): FastChatScaffoldConfig {
	const variant = parseVariant(value);
	const config: FastChatScaffoldConfig = {
		version: 1,
		variant,
		prompt: {
			staticSkillCatalog: true,
			skillRoutingCoaching: true,
			dynamicSkillTools: true,
			retiredModelCoaching: true,
			domainSensing: true,
			situationalRules: true
		},
		routing: {
			domainSensing: true,
			skillPreload: true,
			leanDiscovery: parseBooleanFlag(environment.leanDiscovery, true),
			reachTools: environment.reachTools?.trim().toLowerCase() === 'true',
			// draft_artifact (interactive pages). Exactly 'true' turns it on; anything else is off.
			artifactTools: environment.artifactTools?.trim().toLowerCase() === 'true'
		},
		recovery: {
			softForcedSynthesis: true,
			hardSafetyFinalization: true,
			autonomousRecovery: parseBooleanFlag(environment.autonomousRecovery, false)
		}
	};

	switch (variant) {
		case 'lean-discovery':
			config.routing.leanDiscovery = true;
			break;
		case 'no-static-catalog':
			config.prompt.staticSkillCatalog = false;
			break;
		case 'no-retired-model-coaching':
			config.prompt.retiredModelCoaching = false;
			break;
		case 'model-led-skill-discovery':
			config.prompt.staticSkillCatalog = false;
			config.prompt.skillRoutingCoaching = false;
			break;
		case 'no-server-skill-routing':
			config.prompt.staticSkillCatalog = false;
			config.prompt.skillRoutingCoaching = false;
			config.prompt.domainSensing = false;
			config.routing.domainSensing = false;
			config.routing.skillPreload = false;
			break;
		case 'no-soft-forced-synthesis':
			config.recovery.softForcedSynthesis = false;
			break;
		case 'no-autonomous-recovery':
			config.recovery.autonomousRecovery = false;
			break;
		case 'no-situational-rules':
			config.prompt.situationalRules = false;
			break;
		case 'baseline':
			break;
	}

	return config;
}

export function resolveFastChatScaffoldConfigFromEnv(
	env: Record<string, string | undefined>
): FastChatScaffoldConfig {
	return resolveFastChatScaffoldConfig(env.FASTCHAT_EVAL_SCAFFOLD_VARIANT, {
		leanDiscovery: env.FASTCHAT_LEAN_DISCOVERY,
		autonomousRecovery: env.FASTCHAT_ENABLE_AUTONOMOUS_RECOVERY,
		reachTools: env.AGENTIC_CHAT_REACH_TOOLS_ENABLED,
		artifactTools: env.AGENTIC_CHAT_ARTIFACT_TOOLS_ENABLED
	});
}
