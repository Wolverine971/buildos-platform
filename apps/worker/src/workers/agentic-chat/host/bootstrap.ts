// apps/worker/src/workers/agentic-chat/host/bootstrap.ts
import { createChatContextParentLoader } from '../provider/chat-context-parent';
import { logAgenticChatPersistenceTrace } from '../effects/persistence-trace';
import {
	type LlmCallIncidentClient,
	SupabaseLlmCallIncidentSink
} from '../effects/llm-call-incidents';

import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@buildos/shared-types';
import {
	GLM_53_FLASH_MODEL,
	GPT_56_LUNA_MODEL,
	GPT_6_LUNA_MODEL,
	JSON_PROFILE_MODELS,
	JevClient,
	LLMUsageLogger,
	SmartLLMService,
	modelSupportsCapability
} from '@buildos/smart-llm';
import type { AgenticChatWorkerCapacityEvidenceV1 } from './capacity';
import type { AgenticChatConsumerRuntimeHealth } from './consumer-runtime';
import {
	AgenticChatLlmUsageObserver,
	AgenticChatOpenRouterClient
} from '../provider/openrouter-client';
import {
	AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1,
	ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
	type AgenticChatMutationCapabilityNameV1,
	type AgenticChatProviderMutationCapabilitiesV1
} from '../mutations/tool-catalog';
import { createAgenticChatCompositionRoot } from './composition-root';
import {
	type ContextFinderReadClient,
	PROJECT_SNAPSHOT_LIMITS,
	type WorkspaceFinderReadClient
} from '@buildos/agentic-chat-runtime/context-finder';
import { projectProjectCleanupViewForChat } from '@buildos/agentic-chat-runtime/tools';
import { resolveUserCivilTimezone } from '@buildos/shared-agent-ops';
import { loadProjectCleanupView } from '@buildos/shared-agent-ops/project-cleanup';
import {
	CHAT_CONTEXT_FINDER_HEDGE_MS,
	CHAT_CONTEXT_FINDER_JEV_TIMEOUT_MS,
	ChatContextFinder
} from '../provider/chat-context-finder';
import { ChatWorkspaceFinder, composeContextFinders } from '../provider/chat-workspace-finder';
import type { ChatCarryOption } from '../provider/chat-carry';
import { createChatCarryProjectAccess } from '../provider/chat-carry-access';
import { JevToolSelector } from '../provider/jev-tool-selector';
import { createWorkerKnowledgeSearchPort } from '../tools/knowledge-search';
import { createKnowledgeSiteWalker } from '../tools/knowledge-site-walk';
import { createWebContentCheck, webContentFlagEvent } from '../../agent-run/webContentCheck';
import { logSecurityEventAsync } from '@buildos/shared-agent-ops/ops/security-event-logger';
import { createAgentRunWebResearchPort } from '../../agent-run/webResearchPort';
import {
	WEB_NAVIGATE_DECISION_TIMEOUT_MS,
	WEB_NAVIGATE_MAX_REQUEST_BYTES,
	WEB_NAVIGATE_MODEL,
	createWorkerWebNavigatePort
} from '../tools/web-navigate';
import {
	EMAIL_RELEVANCE_HEDGE_MS,
	EMAIL_RELEVANCE_MAX_REQUEST_BYTES,
	EMAIL_RELEVANCE_MODEL,
	EMAIL_RELEVANCE_TIMEOUT_MS
} from '../tools/email-relevance';
import { JevEmailSearchProvenanceJudge } from '../tools/email-search-provenance';
import { WORKFLOW_CONTEXT_FINDER_TIMEOUT_MS } from '../workflow/context-finder-port';
import {
	AGENTIC_CHAT_WORKFLOW_REQUEST_TIMEOUT_MS,
	AGENTIC_CHAT_WORKFLOW_RESPONSE_HEADERS_TIMEOUT_MS,
	buildAgenticChatWorkflowRoutesV1
} from '../workflow/workflow-dispatch';
import { AgenticChatTurnActivityRegistry, withAgenticChatTurnActivityV1 } from './delivery-health';
import { type AgenticChatConfig, loadAgenticChatConfig } from './config';
import {
	type AgenticChatExecutionObservationRpcClient,
	SupabaseAgenticChatExecutionObservationAdapter
} from '../effects/execution-observation';
import {
	AgenticChatQueueWakeListener,
	type AgenticChatQueueWakeListenerHealthV1,
	type AgenticChatQueueWakeListenerPort,
	type AgenticChatQueueWakeRealtimeClient,
	agenticChatQueueWakeEnabled
} from './queue-wake-listener';

const OPENROUTER_HTTP_REFERER = 'https://build-os.com';
const OPENROUTER_APP_NAME = 'BuildOS Agentic Chat Worker';

type EnabledAgenticChatConfig = AgenticChatConfig;

export type AgenticChatBootstrapState =
	| 'ready'
	| 'starting'
	| 'running'
	| 'stopping'
	| 'stopped'
	| 'failed';

export type AgenticChatMutationCapabilitiesSummaryV1 = {
	provider: { count: number; names: string[] };
	adapter: { count: number; names: string[] };
	advertisedMutationToolNames: string[];
};

export type AgenticChatBootstrapHealth = {
	enabled: boolean;
	healthy: boolean;
	state: AgenticChatBootstrapState;
	reason?: string;
	runtime: AgenticChatConsumerRuntimeHealth | null;
	mutationCapabilities: AgenticChatMutationCapabilitiesSummaryV1 | null;
	/**
	 * `'configured'` or `'missing:<VAR,VAR>'`. Variable names only, never values.
	 * Optional so a caller that cannot reach the bootstrap can still report health.
	 */
	calendarCredentials?: string;
	/** Admission wake transport; informational, never a health failure. */
	queueWake?: AgenticChatQueueWakeListenerHealthV1 | null;
	/** What this worker actually runs with (models, switches, limits); no secrets. */
	settings?: AgenticChatEffectiveSettingsV1 | null;
};

/**
 * The settings this worker is running with, read from its parsed config so the
 * answer is what the code does, not what an env file says. Model names, on/off
 * switches and limits only: never keys, URLs or user ids (allowlists are
 * reported as a count). Reported on /health and logged once at startup
 * (agentic chat teardown 2026-10-18: production values the code can't confirm).
 */
export type AgenticChatEffectiveSettingsV1 = {
	version: 1;
	actingModel: string;
	actingFallbackModels: string[];
	reviewer: {
		/** `env` = AGENTIC_CHAT_REVIEWER_MODEL is set; `code_default` = the built-in chain. */
		source: 'env' | 'code_default';
		model: string;
		fallbackModels: string[];
	};
	switches: {
		jevToolSelection: string;
		holdUncommissionedWrites: boolean;
		providerIncidents: boolean;
		liveVision: boolean;
		consumptionBilling: boolean;
		/** Context finder (project + global chat): 'all', or how many users are on the allowlist. */
		contextFinderChatUsers: 'all' | number;
	};
	limits: {
		concurrency: number;
		providerBudgetMs: number;
		maxToolRounds: number;
		orchestrationTokenBudget: number;
		maxToolCalls: number;
		maxToolConcurrency: number;
	};
};

export function summarizeAgenticChatEffectiveSettingsV1(
	config: AgenticChatConfig
): AgenticChatEffectiveSettingsV1 {
	const acting = config.provider.routes[0]!;
	const reviewer = buildAgenticChatSemanticReviewerRoutes(
		config.provider.routes,
		config.provider.reviewer
	)[0]!;
	const chatUsers = config.contextFinderChatUserIds ?? [];
	return {
		version: 1,
		actingModel: acting.model,
		actingFallbackModels: [...(acting.fallbackModels ?? [])],
		reviewer: {
			source: config.provider.reviewer ? 'env' : 'code_default',
			model: reviewer.model,
			fallbackModels: [...(reviewer.fallbackModels ?? [])]
		},
		switches: {
			jevToolSelection: config.jevToolSelection,
			holdUncommissionedWrites: config.holdUncommissionedWrites === true,
			providerIncidents: config.providerIncidentsEnabled !== false,
			liveVision: config.liveVisionEnabled,
			consumptionBilling: config.consumptionBillingEnabled,
			contextFinderChatUsers: chatUsers === 'all' ? 'all' : chatUsers.length
		},
		limits: {
			concurrency: config.consumer.concurrency,
			providerBudgetMs: config.providerBudgetMs,
			maxToolRounds: config.maxProviderRounds,
			orchestrationTokenBudget: config.orchestrationTokenBudget,
			maxToolCalls: config.maxToolCalls,
			maxToolConcurrency: config.maxToolConcurrency
		}
	};
}

/**
 * Calendar reads and writes run on this service now, so the credentials must be
 * on this service too. When they are not, every calendar tool reports
 * `credentials_not_configured` — which is only self-diagnosing if startup says
 * so out loud. Names only: this never reads or logs a value.
 */
const CALENDAR_CREDENTIAL_ENV_VARS = [
	'PRIVATE_CALENDAR_TOKEN_ENCRYPTION_KEY_V1',
	'PRIVATE_GOOGLE_CALENDAR_CLIENT_ID',
	'PRIVATE_GOOGLE_CALENDAR_CLIENT_SECRET',
	'PRIVATE_GOOGLE_CLIENT_ID',
	'PRIVATE_GOOGLE_CLIENT_SECRET'
] as const;

export function summarizeAgenticChatCalendarCredentialsV1(environment: NodeJS.ProcessEnv): {
	status: string;
	missing: string[];
} {
	const missing = CALENDAR_CREDENTIAL_ENV_VARS.filter(
		(name) => !environment[name]?.trim()
	) as string[];
	return {
		status: missing.length === 0 ? 'configured' : `missing:${missing.join(',')}`,
		missing
	};
}

/**
 * Reduce the unified mutation capability surface to the backwards-compatible
 * health shape operators and the e2e harness read back. Provider advertisement
 * and adapter installation intentionally report the same code-owned catalog.
 * Names only — this never touches environment values.
 */
export function summarizeAgenticChatMutationCapabilitiesV1(
	capabilities: Readonly<Partial<AgenticChatProviderMutationCapabilitiesV1>> | undefined
): AgenticChatMutationCapabilitiesSummaryV1 {
	const providerNames: AgenticChatMutationCapabilityNameV1[] = [];
	const adapterNames: AgenticChatMutationCapabilityNameV1[] = [];
	const advertisedMutationToolNames: string[] = [];

	for (const [capability, toolName] of AGENTIC_CHAT_MUTATION_CAPABILITY_TOOLS_V1) {
		const enabled = capabilities?.[capability] === true;
		if (enabled) {
			providerNames.push(capability);
			adapterNames.push(capability);
			advertisedMutationToolNames.push(toolName);
		}
	}

	return {
		provider: { count: providerNames.length, names: providerNames },
		adapter: { count: adapterNames.length, names: adapterNames },
		advertisedMutationToolNames
	};
}

export type AgenticChatBootstrapCompositionPort = {
	runtime: {
		start(): Promise<void>;
		stop(): Promise<void>;
		wake(): Promise<void>;
		setWakeChannelHealthy(healthy: boolean): void;
		getHealth(): AgenticChatConsumerRuntimeHealth;
	};
	capacity: {
		collect(): Promise<AgenticChatWorkerCapacityEvidenceV1 | null>;
	};
};

export type AgenticChatBootstrapCompositionFactoryInput = {
	client: SupabaseClient<Database>;
	config: EnabledAgenticChatConfig;
	fetchImpl?: typeof fetch;
	onUsageError?: (error: unknown) => void;
	onConsumptionBillingError?: (error: unknown) => void;
};

export type AgenticChatBootstrapOptions = {
	client: SupabaseClient<Database>;
	environment?: NodeJS.ProcessEnv;
	fetchImpl?: typeof fetch;
	onUsageError?: (error: unknown) => void;
	onConsumptionBillingError?: (error: unknown) => void;
	createComposition?: (
		input: AgenticChatBootstrapCompositionFactoryInput
	) => AgenticChatBootstrapCompositionPort;
	/**
	 * Admission wake transport. Defaults to a private Realtime Broadcast listener
	 * on `client`; null keeps the worker on durable polling alone.
	 */
	queueWake?: AgenticChatQueueWakeListenerPort | null;
};

export type AgenticChatBootstrapStartResult = 'started';

/**
 * Build the production operational boundary without publishing capacity or
 * changing web admission. Only chat-worker.ts constructs this bootstrap, so
 * incomplete configuration fails the dedicated service startup.
 */
export function createAgenticChatBootstrap(
	options: AgenticChatBootstrapOptions
): AgenticChatBootstrap {
	const config = loadAgenticChatConfig(options.environment);
	const mutationCapabilities = summarizeAgenticChatMutationCapabilitiesV1(
		ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1
	);
	const calendarCredentials = summarizeAgenticChatCalendarCredentialsV1(
		options.environment ?? process.env
	);
	// Never fails startup: a chat worker without calendar credentials still runs
	// every non-calendar turn. It just must not be silent about it.
	if (calendarCredentials.missing.length > 0) {
		console.warn(
			JSON.stringify({
				event: 'agentic_chat_calendar_credentials_missing',
				missingVariables: calendarCredentials.missing,
				impact: 'Calendar reads and writes on this service will report credentials_not_configured until these variables are set.',
				remediation:
					'Set them on this Railway service with values byte-identical to Vercel production.'
			})
		);
	}
	// One-line, JSON-ish startup record of the write surface — capability and
	// tool names/counts only, never env values — so operators and the e2e
	// harness can confirm what mutation capability shipped without reading env.
	console.log(
		JSON.stringify({
			event: 'agentic_chat_mutation_capabilities',
			provider: mutationCapabilities.provider,
			adapter: mutationCapabilities.adapter,
			advertisedMutationToolNames: mutationCapabilities.advertisedMutationToolNames
		})
	);

	const settings = summarizeAgenticChatEffectiveSettingsV1(config);
	console.log(JSON.stringify({ event: 'agentic_chat_effective_settings', ...settings }));

	const createComposition = options.createComposition ?? createDefaultComposition;
	const composition = createComposition({
		client: options.client,
		config,
		fetchImpl: options.fetchImpl,
		onUsageError: options.onUsageError,
		onConsumptionBillingError: options.onConsumptionBillingError
	});
	const environment = options.environment ?? process.env;
	const queueWake =
		options.queueWake !== undefined
			? options.queueWake
			: agenticChatQueueWakeEnabled(environment)
				? new AgenticChatQueueWakeListener({
						client: options.client as unknown as AgenticChatQueueWakeRealtimeClient
					})
				: null;
	return new AgenticChatBootstrap(
		composition,
		mutationCapabilities,
		calendarCredentials.status,
		queueWake,
		settings
	);
}

export class AgenticChatBootstrap {
	private state: AgenticChatBootstrapState;
	private startPromise: Promise<AgenticChatBootstrapStartResult> | null = null;
	private stopPromise: Promise<void> | null = null;
	private lastError: string | null = null;

	constructor(
		private readonly composition: AgenticChatBootstrapCompositionPort,
		private readonly mutationCapabilities: AgenticChatMutationCapabilitiesSummaryV1 | null = null,
		private readonly calendarCredentials: string = 'configured',
		private readonly queueWake: AgenticChatQueueWakeListenerPort | null = null,
		private readonly settings: AgenticChatEffectiveSettingsV1 | null = null
	) {
		this.state = 'ready';
	}

	start(): Promise<AgenticChatBootstrapStartResult> {
		if ((this.state === 'starting' || this.state === 'running') && this.startPromise) {
			return this.startPromise;
		}
		if (this.state !== 'ready') {
			return Promise.reject(
				new Error(`Agentic Chat bootstrap cannot start from ${this.state}`)
			);
		}

		this.state = 'starting';
		this.startPromise = this.startRuntime();
		return this.startPromise;
	}

	stop(): Promise<void> {
		if (this.stopPromise) return this.stopPromise;
		this.stopPromise = this.stopRuntime();
		return this.stopPromise;
	}

	async wake(): Promise<boolean> {
		if (this.state !== 'running') return false;
		await this.composition.runtime.wake();
		return true;
	}

	async collectCapacityEvidence(): Promise<AgenticChatWorkerCapacityEvidenceV1 | null> {
		if (this.state !== 'running') return null;
		try {
			if (!this.composition.runtime.getHealth().healthy) return null;
			return await this.composition.capacity.collect();
		} catch {
			return null;
		}
	}

	getHealth(): AgenticChatBootstrapHealth {
		const runtime = this.safeRuntimeHealth();
		const mutationCapabilities = this.mutationCapabilities;
		const calendarCredentials = this.calendarCredentials;
		const queueWake = this.safeQueueWakeHealth();
		const settings = this.settings;
		if (this.state === 'running') {
			return runtime?.healthy
				? {
						enabled: true,
						healthy: true,
						state: this.state,
						runtime,
						mutationCapabilities,
						calendarCredentials,
						queueWake,
						settings
					}
				: {
						enabled: true,
						healthy: false,
						state: this.state,
						reason: runtime?.reason ?? 'runtime_health_unavailable',
						runtime,
						mutationCapabilities,
						calendarCredentials,
						queueWake,
						settings
					};
		}
		if (this.state === 'stopping' || this.state === 'stopped') {
			return {
				enabled: true,
				healthy: true,
				state: this.state,
				reason: this.state,
				runtime,
				mutationCapabilities,
				calendarCredentials,
				queueWake,
				settings
			};
		}
		return {
			enabled: true,
			healthy: false,
			state: this.state,
			reason: this.state === 'failed' ? (this.lastError ?? 'bootstrap_failed') : this.state,
			runtime,
			mutationCapabilities,
			calendarCredentials,
			queueWake,
			settings
		};
	}

	private async startRuntime(): Promise<AgenticChatBootstrapStartResult> {
		try {
			await this.composition.runtime.start();
			this.state = 'running';
			// Subscribe only once the queue can claim. The listener never throws
			// and re-subscribes on its own; polling covers any gap.
			this.startQueueWake();
			return 'started';
		} catch (error) {
			this.lastError = canonicalError(error);
			this.state = 'failed';
			throw error;
		}
	}

	private async stopRuntime(): Promise<void> {
		if (this.state === 'stopped') return;
		if (this.state === 'starting' && this.startPromise) {
			await this.startPromise.catch(() => undefined);
		}
		this.state = 'stopping';
		try {
			// Leave the wake channel first, but do not wait on its socket before the
			// runtime stops claiming: a claim in that gap would start a turn this
			// worker then has to drain instead of the live replacement deploy.
			const wakeStopped = this.stopQueueWake();
			await this.composition.runtime.stop();
			await wakeStopped;
			this.state = 'stopped';
		} catch (error) {
			this.lastError = canonicalError(error);
			this.state = 'failed';
			throw error;
		}
	}

	private startQueueWake(): void {
		this.composition.runtime.setWakeChannelHealthy(false);
		try {
			this.queueWake?.start(
				() => this.wake(),
				(healthy) => this.composition.runtime.setWakeChannelHealthy(healthy)
			);
		} catch (error) {
			this.composition.runtime.setWakeChannelHealthy(false);
			console.warn(
				JSON.stringify({
					event: 'agentic_chat_queue_wake_start_failed',
					error: canonicalError(error)
				})
			);
		}
	}

	private async stopQueueWake(): Promise<void> {
		try {
			await this.queueWake?.stop();
		} catch {
			// The wake hint cannot block draining the durable queue.
		}
	}

	private safeQueueWakeHealth(): AgenticChatQueueWakeListenerHealthV1 | null {
		try {
			return this.queueWake?.getHealth() ?? null;
		} catch {
			return null;
		}
	}

	private safeRuntimeHealth(): AgenticChatConsumerRuntimeHealth | null {
		try {
			return this.composition.runtime.getHealth();
		} catch {
			return null;
		}
	}
}

function createDefaultComposition(
	input: AgenticChatBootstrapCompositionFactoryInput
): AgenticChatBootstrapCompositionPort {
	// Worker terminal billing must observe committed current-turn usage whenever
	// the database is healthy. The executor joins usage before billing; errors are reported
	// so strict accounting cannot strand terminal user-visible truth.
	const usageLogger = new LLMUsageLogger({
		supabase: input.client,
		failureMode: 'throw'
	});
	const executionObservations = new SupabaseAgenticChatExecutionObservationAdapter(
		input.client as unknown as AgenticChatExecutionObservationRpcClient
	);
	const usageObserver = new AgenticChatLlmUsageObserver(usageLogger);
	// One process-local registry sees provider attempts from both clients for
	// per-turn progress health; the durable observation writes are unchanged.
	const turnActivity = new AgenticChatTurnActivityRegistry();
	const clientPorts = {
		usage: usageObserver,
		onPersistenceTrace: logAgenticChatPersistenceTrace,
		executionObservations: withAgenticChatTurnActivityV1(executionObservations, turnActivity),
		onUsageError: input.onUsageError,
		onExecutionObservationError: input.onUsageError,
		// Stalled and failed model requests, captured in full off the turn's path.
		...(input.config.providerIncidentsEnabled !== false
			? {
					incidents: new SupabaseLlmCallIncidentSink(
						input.client as unknown as LlmCallIncidentClient
					)
				}
			: {})
	};
	const clientOptions = {
		httpReferer: OPENROUTER_HTTP_REFERER,
		appName: OPENROUTER_APP_NAME,
		fetchImpl: input.fetchImpl
	};
	const providerClient = new AgenticChatOpenRouterClient(clientPorts, {
		...clientOptions,
		routes: input.config.provider.routes,
		...(input.config.provider.responseHeadersTimeoutMs
			? { responseHeadersTimeoutMs: input.config.provider.responseHeadersTimeoutMs }
			: {})
	});
	const semanticReviewerClient = new AgenticChatOpenRouterClient(clientPorts, {
		...clientOptions,
		routes: buildAgenticChatSemanticReviewerRoutes(
			input.config.provider.routes,
			input.config.provider.reviewer
		),
		temperature: 0,
		maxTokens: AGENTIC_CHAT_SEMANTIC_REVIEWER_MAX_TOKENS,
		requestTimeoutMs: AGENTIC_CHAT_SEMANTIC_REVIEWER_REQUEST_TIMEOUT_MS
	});
	const jevMode = input.config.jevToolSelection;
	const toolSelector =
		jevMode === 'off'
			? undefined
			: new JevToolSelector({
					// Same validated OpenRouter credential as the acting route.
					apiKey: input.config.provider.routes[0]!.apiKey,
					mode: jevMode,
					holdUncommissionedWrites: input.config.holdUncommissionedWrites === true,
					fetchImpl: input.fetchImpl,
					usage: usageLogger,
					onUsageError: input.onUsageError
				});
	// Ordinary project chat: Jev-ranked "Working from" chips (CONTEXT_FINDER_2026-09-22.md).
	// Global chat: Jev picks the projects first, then digs (JEV_GLOBAL_CONTEXT_2026-09-23.md).
	// Both run for the allowlisted users only (AGENTIC_CHAT_CONTEXT_FINDER_CHAT_USER_IDS).
	const contextFinderUserIds = input.config.contextFinderChatUserIds ?? [];
	const carryUserIds = input.config.carryUserIds ?? [];
	const contextFinderJev =
		contextFinderUserIds === 'all' || contextFinderUserIds.length > 0
			? new JevClient({
					apiKey: (
						input.config.provider.routes.find((route) => route.kind === 'openrouter') ??
						input.config.provider.routes[0]!
					).apiKey,
					timeoutMs: CHAT_CONTEXT_FINDER_JEV_TIMEOUT_MS,
					maxRequestBytes: 96_000,
					retryOnce: false,
					// About 26% of Jev calls land in a 2-3 s lane, independently; a hedge
					// rescues most (48/48 hop-1 calls under 1.4 s hedged vs 7 timeouts unhedged).
					hedgeAfterMs: CHAT_CONTEXT_FINDER_HEDGE_MS,
					usage: usageLogger,
					...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {}),
					title: 'BuildOS Context Finder (chat)'
				})
			: null;
	// One carry for both finders (AGENTIC_CHAT_CARRY_USER_IDS). Records from a project other
	// than the chat's own are read only after the tools' own access check says this user can
	// read that project now.
	const carry: ChatCarryOption | null =
		carryUserIds === 'all' || carryUserIds.length > 0
			? {
					userIds: carryUserIds,
					load: ({ sessionId, userId }) =>
						loadSessionWorkingSet(input.client, sessionId, userId),
					projectAccess: createChatCarryProjectAccess(input.client)
				}
			: null;
	const contextFinder = contextFinderJev
		? composeContextFinders(
				new ChatContextFinder({
					userIds: contextFinderUserIds,
					// Service client; the turn's project access was checked at admission.
					client: input.client as unknown as ContextFinderReadClient,
					decider: contextFinderJev,
					loadTimezone: (userId) => resolveUserCivilTimezone(input.client, userId),
					// A sub-project's parent, when the user can open it (family RPC).
					loadParent: createChatContextParentLoader(input.client as never),
					// Carry (tasker 153): last turn's working set, from its committed
					// `last_turn_context` event (the same row web reads for continuity).
					...(carry ? { carry } : {}),
					// A broad request's snapshot carries the open cleanup set, sized to
					// fit it (get_project_cleanup's projection, at the snapshot budget).
					loadCleanup: async (projectId) =>
						projectProjectCleanupViewForChat(
							await loadProjectCleanupView(input.client as never, projectId, {
								verify: false
							}),
							PROJECT_SNAPSHOT_LIMITS.cleanupChars
						)
				}),
				new ChatWorkspaceFinder({
					userIds: contextFinderUserIds,
					// Service client; the loader scopes to the user's accessible projects.
					client: input.client as unknown as WorkspaceFinderReadClient,
					decider: contextFinderJev,
					// The same carry in an Everything chat: the set belongs to the chat.
					...(carry ? { carry } : {})
				})
			)
		: undefined;
	// web_navigate: Jev picks links, code fetches politely, Tavily renders pages a
	// plain fetch cannot read. Same OpenRouter credential as the acting route.
	const webNavigationJev = new JevClient({
		apiKey: (
			input.config.provider.routes.find((route) => route.kind === 'openrouter') ??
			input.config.provider.routes[0]!
		).apiKey,
		model: WEB_NAVIGATE_MODEL,
		timeoutMs: WEB_NAVIGATE_DECISION_TIMEOUT_MS,
		maxRequestBytes: WEB_NAVIGATE_MAX_REQUEST_BYTES,
		title: 'BuildOS Web Navigation',
		usage: usageLogger,
		...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {})
	});
	// The tripwire on web text: Jev is asked whether a page a web tool is about to return has
	// text written to steer an AI. A flagged page is kept and marked, shown in the work log,
	// carried to the write review, and recorded as a security event (webContentCheck.ts).
	const webContentCheck = createWebContentCheck({
		jev: new JevClient({
			apiKey: (
				input.config.provider.routes.find((route) => route.kind === 'openrouter') ??
				input.config.provider.routes[0]!
			).apiKey,
			timeoutMs: 2_500,
			retryOnce: false,
			// Jev latency is bimodal; one hedge rescues most slow calls.
			hedgeAfterMs: 800,
			title: 'BuildOS Web Content Check',
			usage: usageLogger,
			...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {})
		}),
		onFlag: (verdict, flagContext) =>
			logSecurityEventAsync(webContentFlagEvent(verdict, flagContext), {
				supabase: input.client as never
			})
	});
	const webNavigator = createWorkerWebNavigatePort({
		jev: webNavigationJev,
		tavilyApiKey:
			process.env.PRIVATE_TAVILY_API_KEY?.trim() ||
			process.env.TAVILY_API_KEY?.trim() ||
			null,
		usage: usageLogger
	});
	// Guided search (find_in_knowledge, explore_knowledge): Jev judges entries from the
	// user's own graph against the question's parts (the inside search). An outside hop
	// is read by one structured model call: everything the searches returned goes to it, and
	// it lists the entries and answers the question's parts for each. Jev's part outside is
	// navigation only: on a site a search led to, it ranks the links toward the page that is
	// wanted (leadership, about, contact) and code follows them; those pages are added to
	// what the reading model gets. Same OpenRouter
	// credential. The reading model is built on first use, so a chat that never searches
	// pays nothing.
	const knowledgeSearchApiKey = (
		input.config.provider.routes.find((route) => route.kind === 'openrouter') ??
		input.config.provider.routes[0]!
	).apiKey;
	let knowledgeSearchLlm: SmartLLMService | null = null;
	const knowledgeSearch = createWorkerKnowledgeSearchPort({
		client: input.client,
		decider: new JevClient({
			apiKey: knowledgeSearchApiKey,
			timeoutMs: 8_000,
			maxRequestBytes: 96_000,
			retryOnce: false,
			// Jev latency is bimodal; one hedge rescues most slow calls.
			hedgeAfterMs: 2_000,
			title: 'BuildOS Guided Search',
			usage: usageLogger,
			...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {})
		}),
		llm: {
			getJSONResponse: (options) =>
				(knowledgeSearchLlm ??= new SmartLLMService({
					apiKey: knowledgeSearchApiKey,
					httpReferer: 'https://build-os.com',
					appName: 'BuildOS Guided Search',
					supabase: input.client,
					...(input.fetchImpl ? { fetch: input.fetchImpl } : {})
				})).getJSONResponse(options)
		},
		makeSearchPort: () => createAgentRunWebResearchPort({ purpose: 'knowledge_research' }),
		siteWalker: createKnowledgeSiteWalker({ jev: webNavigationJev }),
		contentCheck: webContentCheck,
		usage: usageLogger
	});
	// scan_email_inbox scores relevance and search_email_messages authorizes its
	// query with Jev; one hedged client serves both (same OpenRouter credential).
	const emailJev = new JevClient({
		apiKey: (
			input.config.provider.routes.find((route) => route.kind === 'openrouter') ??
			input.config.provider.routes[0]!
		).apiKey,
		model: EMAIL_RELEVANCE_MODEL,
		timeoutMs: EMAIL_RELEVANCE_TIMEOUT_MS,
		maxRequestBytes: EMAIL_RELEVANCE_MAX_REQUEST_BYTES,
		retryOnce: false,
		hedgeAfterMs: EMAIL_RELEVANCE_HEDGE_MS,
		title: 'BuildOS Email Scan',
		usage: usageLogger,
		...(input.fetchImpl ? { fetchImpl: input.fetchImpl } : {})
	});
	// Tasker 87: a separate client whose routes use only priced workflow models.
	const workflowExecutionEnabled = input.config.workflowV4ExecutionEnabled === true;
	const workflowClient = workflowExecutionEnabled
		? new AgenticChatOpenRouterClient(clientPorts, {
				...clientOptions,
				routes: buildAgenticChatWorkflowRoutesV1(input.config.provider.routes),
				requestTimeoutMs: AGENTIC_CHAT_WORKFLOW_REQUEST_TIMEOUT_MS,
				responseHeadersTimeoutMs: AGENTIC_CHAT_WORKFLOW_RESPONSE_HEADERS_TIMEOUT_MS
			})
		: undefined;
	return createAgenticChatCompositionRoot({
		client: input.client,
		providerClient,
		semanticReviewerClient,
		...(toolSelector ? { toolSelector } : {}),
		...(contextFinder ? { contextFinder } : {}),
		webNavigator,
		webContentCheck,
		knowledgeSearch,
		usage: usageLogger,
		emailRelevanceDecider: emailJev,
		emailSearchProvenance: new JevEmailSearchProvenanceJudge(emailJev),
		providerConfigured: true,
		workflowPrototypeUserIds: input.config.workflowPrototypeUserIds,
		workflowV4: {
			preparationEnabled: input.config.workflowV4PreparationEnabled === true,
			executionEnabled: workflowExecutionEnabled,
			specialistWorkflowsEnabled: input.config.specialistWorkflowsEnabled === true,
			documentReadToolsEnabled: input.config.documentReadToolsEnabled === true,
			publishedSpecialistsEnabled: input.config.publishedSpecialistsEnabled === true,
			projectReviewV2Enabled: input.config.projectReviewV2Enabled === true,
			projectReviewV3Enabled: input.config.projectReviewV3Enabled === true,
			documentEvidenceHandoffEnabled: input.config.documentEvidenceHandoffEnabled,
			contextFinderEnabled:
				workflowExecutionEnabled && input.config.contextFinderEnabled === true,
			contextFinderDecider:
				workflowExecutionEnabled && input.config.contextFinderEnabled === true
					? new JevClient({
							apiKey: input.config.provider.routes.find(
								(route) => route.kind === 'openrouter'
							)!.apiKey,
							timeoutMs: WORKFLOW_CONTEXT_FINDER_TIMEOUT_MS,
							maxRequestBytes: 96_000,
							retryOnce: false,
							usage: usageLogger,
							fetchImpl: input.fetchImpl,
							title: 'BuildOS Context Finder'
						})
					: undefined,
			runnerClient: workflowClient,
			reasoning: input.config.workflowReasoning
		},
		liveVisionEnabled: input.config.liveVisionEnabled,
		consumptionBillingEnabled: input.config.consumptionBillingEnabled,
		mutationCapabilities: ALL_AGENTIC_CHAT_MUTATION_CAPABILITIES_V1,
		liveVisionFetchImpl: input.fetchImpl,
		consumerConfig: input.config.consumer,
		publisherConfig: input.config.publisher,
		providerBudgetMs: input.config.providerBudgetMs,
		maxProviderRounds: input.config.maxProviderRounds,
		orchestrationTokenBudget: input.config.orchestrationTokenBudget,
		maxToolCalls: input.config.maxToolCalls,
		maxToolConcurrency: input.config.maxToolConcurrency,
		onExecutionObservationError: input.onUsageError,
		turnActivity,
		onConsumptionBillingError: input.onConsumptionBillingError ?? input.onUsageError
	});
}

/**
 * Reuse the validated OpenRouter credential/route policy, but select a
 * tool-capable model distinct from the acting models. An explicit reviewer
 * policy restricts both primary and fallbacks; omitted policy uses the
 * reviewed default without additional model fallbacks.
 */
/**
 * The reviewer's completion budget covers hidden reasoning as well as the
 * decision it writes. `reasoning: { exclude: true }` keeps reasoning out of the
 * stream but not out of this budget, so a reasoning model can spend most of the
 * allowance thinking and then be cut off mid-`arguments`.
 *
 * At the previous 1_200 the 2026-08-20 battery lost both `project-organize`
 * turns exactly that way: 1007 and 593 reasoning tokens against a 1200 cap, both
 * reported by the provider as `finish_reason: "tool_calls"`. Across 32 reviewer
 * calls in that battery the largest that completed was 909, so this leaves real
 * headroom for reasoning plus a long decision while staying a firm bound. Only
 * tokens actually generated are billed, so raising the ceiling does not raise
 * the cost of the calls that already fit. Reconfirmed against the 2026-09-08
 * audit window (p50 767 completion tokens, reasoning included) when reviewer
 * passes moved to `reasoning.effort: low` (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F80).
 */
export const AGENTIC_CHAT_SEMANTIC_REVIEWER_MAX_TOKENS = 4_000;

/**
 * A reviewer pass is one bounded tool-choice decision over a filtered
 * evidence set, not a streamed answer; the acting client's 90s ceiling let a
 * stalled reviewer route eat most of the turn wall before failing over
 * (audit 2026-09-02, Finding 5: minute-long reviewer tail).
 */
export const AGENTIC_CHAT_SEMANTIC_REVIEWER_REQUEST_TIMEOUT_MS = 45_000;

/**
 * Luna is served with zero data retention only on Azure (OpenRouter
 * /endpoints/zdr, 2026-09-24). Every reviewer request requires ZDR (tasker
 * 103), so OpenAI's own `openai/fast` and `openai` tiers can no longer serve
 * it. The acting route's order describes DeepSeek endpoints and never carries over.
 */
export const AGENTIC_CHAT_SEMANTIC_REVIEWER_PROVIDER_ORDER = Object.freeze(['azure']);
// Tasker 108 (DJ 2026-09-25): gpt-6-luna's Azure ZDR endpoints recovered
// (99.7–99.97% 30-min uptime) and it costs $0.10/$0.50 per M vs 5.6's
// $0.20/$1.20 (~$0.0011 vs $0.0022 per prod review). Tasker 103 had pinned
// 5.6 only while 6's ZDR hosts were degraded.
// DJ 2026-09-25: GPT-5.6 is retired from the default chain. The replay
// (scripts/reviewer-model-replay.ts) matched 8 of 14 samples of 7 real
// 5.6 reviews; 3 approvals where 5.6 revised are the thing to watch in prod.
export const DEFAULT_AGENTIC_CHAT_SEMANTIC_REVIEWER_MODEL = GPT_6_LUNA_MODEL;
const LUNA_REVIEWER_MODELS: ReadonlySet<string> = new Set([GPT_56_LUNA_MODEL, GPT_6_LUNA_MODEL]);
/**
 * Never a default reviewer fallback: 2026-09-04 GLM 5.3 Flash approved a
 * dependency correction without declaring its endpoints. An explicit policy
 * may still name it; the operator has then evaluated it
 * (AGENTIC_CHAT_HARNESS_AUDIT_2026-09-08 F81).
 */
export const AGENTIC_CHAT_SEMANTIC_REVIEWER_DEFAULT_EXCLUDED_MODELS: ReadonlySet<string> = new Set([
	GLM_53_FLASH_MODEL
]);

export function buildAgenticChatSemanticReviewerRoutes(
	routes: EnabledAgenticChatConfig['provider']['routes'],
	policy?: EnabledAgenticChatConfig['provider']['reviewer']
): EnabledAgenticChatConfig['provider']['routes'] {
	const actingModels = new Set(
		routes.flatMap((route) => [route.model, ...(route.fallbackModels ?? [])])
	);
	// Preserve the deployed default until a replacement passes semantic replay.
	// An explicit policy opts out of the legacy fallback pool; only the
	// operator's listed alternatives can then be used.
	const reviewerCandidates = policy
		? [policy.model, ...policy.fallbackModels]
		: [
				DEFAULT_AGENTIC_CHAT_SEMANTIC_REVIEWER_MODEL,
				...JSON_PROFILE_MODELS.powerful,
				...JSON_PROFILE_MODELS.maximum
			].filter((model) => !AGENTIC_CHAT_SEMANTIC_REVIEWER_DEFAULT_EXCLUDED_MODELS.has(model));
	if (policy) {
		for (const candidate of reviewerCandidates) {
			if (!modelSupportsCapability(candidate, 'tools')) {
				throw new Error(
					`Agentic Chat reviewer model must be a catalogued tool-capable model: ${candidate}`
				);
			}
			if (actingModels.has(candidate)) {
				throw new Error(
					`Agentic Chat semantic reviewer cannot be the acting model: ${candidate}`
				);
			}
		}
		if (
			new Set(reviewerCandidates).size !== reviewerCandidates.length ||
			policy.fallbackModels.length > 3
		) {
			throw new Error(
				'Agentic Chat reviewer policy requires unique models and at most three fallbacks'
			);
		}
	}
	const toolCapableCandidates = [...reviewerCandidates].filter(
		(model, index, models) =>
			models.indexOf(model) === index && modelSupportsCapability(model, 'tools')
	);
	const candidates = toolCapableCandidates.filter((model) => !actingModels.has(model));
	const model = candidates[0];
	if (!model) {
		// The reviewer is the only thing that caught a guessed-target write in
		// production; a reviewer that is the acting model reviews its own work.
		// Fail the dedicated service at startup rather than degrade silently.
		throw new Error(
			`Agentic Chat semantic reviewer cannot be the acting model: every reviewed tool-capable candidate (${toolCapableCandidates.join(', ') || 'none'}) is already in the acting route (${Array.from(actingModels).join(', ')}). Set AGENTIC_CHAT_REVIEWER_MODEL to a distinct model, or change the acting route.`
		);
	}
	return Object.freeze(
		routes.map((route) =>
			Object.freeze({
				...route,
				id: `${route.id}_semantic_reviewer`,
				model,
				fallbackModels: Object.freeze(candidates.slice(1, 4)),
				// Provider evidence is per model. The acting route's `order` and
				// `ignore` describe DeepSeek's endpoints (Azure serves it at 112 ms
				// per token; it is Luna's only ZDR host), so none of it carries over.
				providerRouting: Object.freeze({
					allow_fallbacks: true,
					...(LUNA_REVIEWER_MODELS.has(model)
						? { order: AGENTIC_CHAT_SEMANTIC_REVIEWER_PROVIDER_ORDER }
						: {})
				})
			})
		)
	);
}

function canonicalError(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error ?? '');
	return message.trim().slice(0, 1_000) || 'Agentic Chat bootstrap failed';
}

/**
 * The session's latest committed `last_turn_context.working_set` (tasker 153), or null. Scoped
 * by session and user; the finder then checks every id against the current records of the
 * project it names, after an access check for any project that is not the chat's own.
 */
async function loadSessionWorkingSet(
	client: SupabaseClient<Database>,
	sessionId: string,
	userId: string
): Promise<unknown> {
	const { data, error } = await client
		.from('chat_turn_events')
		.select('payload')
		.eq('session_id', sessionId)
		.eq('user_id', userId)
		.eq('event_type', 'last_turn_context')
		.order('created_at', { ascending: false })
		.limit(1)
		.maybeSingle();
	if (error || !data) return null;
	const payload = data.payload as { context?: { working_set?: unknown } } | null;
	return payload?.context?.working_set ?? null;
}
