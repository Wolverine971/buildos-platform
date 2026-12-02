<!-- apps/web/src/lib/components/profile/AgentKeysTab.svelte -->
<script lang="ts">
	import { staggerIn } from '$lib/attachments/stagger-in';
	import { onDestroy, onMount } from 'svelte';
	import { browser } from '$app/environment';
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import {
		Activity,
		AlertTriangle,
		BarChart3,
		ChevronDown,
		ChevronRight,
		CircleCheck,
		Copy,
		ExternalLink,
		Key,
		Plus,
		RefreshCw,
		ShieldCheck,
		Trash2
	} from '$lib/icons/lucide';
	import type {
		BuildosAgentAllowedOp,
		BuildosAgentAvailableProject,
		BuildosAgentCallerListResponse,
		BuildosAgentCallerProvisionRequest,
		BuildosAgentCallerProvisionResponse,
		BuildosAgentCallerSummary,
		BuildosAgentIdentitySummary,
		BuildosAgentUsageEvent,
		BuildosAgentUsagePeriod,
		BuildosAgentScopeMode,
		BuildosAgentProjectScopeMode
	} from '@buildos/shared-types';
	import {
		BUILDOS_AGENT_READ_OPS,
		BUILDOS_AGENT_WRITE_OPS,
		OPENCLAW_DEFAULT_WRITE_OPS
	} from '@buildos/shared-types';
	import Button from '$lib/components/ui/Button.svelte';
	import ConfirmationModal from '$lib/components/ui/ConfirmationModal.svelte';
	import FormField from '$lib/components/ui/FormField.svelte';
	import Modal from '$lib/components/ui/Modal.svelte';
	import Select from '$lib/components/ui/Select.svelte';
	import TextInput from '$lib/components/ui/TextInput.svelte';
	import SettingsCard from './_shared/SettingsCard.svelte';
	import { toastService } from '$lib/stores/toast.store';
	import {
		AGENT_CLIENT_PROFILES,
		buildBuildosEnvBlock,
		buildCallerKeyForProfile,
		getAgentClientProfile,
		inferAgentClientProfileId,
		type AgentClientProfileId
	} from '$lib/agent-call/agent-client-profiles';

	interface Props {
		onsuccess?: (event: { message: string }) => void;
		onerror?: (event: { message: string }) => void;
	}

	type WritePermissionOption = {
		op: BuildosAgentAllowedOp;
		label: string;
		description: string;
	};

	const WRITE_PERMISSION_OPTIONS: WritePermissionOption[] = [
		{
			op: 'onto.task.create',
			label: 'Create tasks',
			description: 'Allow the agent to add new tasks in permitted projects.'
		},
		{
			op: 'onto.task.update',
			label: 'Update tasks',
			description: 'Allow the agent to change task fields like title, status, and due date.'
		},
		{
			op: 'onto.document.create',
			label: 'Create documents',
			description: 'Allow the agent to save markdown documents into projects.'
		},
		{
			op: 'onto.document.update',
			label: 'Update documents',
			description: 'Allow the agent to edit existing document metadata and content.'
		},
		{
			op: 'onto.task.docs.create_or_attach',
			label: 'Attach task documents',
			description: 'Allow the agent to create or attach documents for permitted tasks.'
		},
		{
			op: 'onto.document.tree.move',
			label: 'Move documents',
			description: 'Allow the agent to place or reorder documents in project trees.'
		},
		{
			op: 'onto.asset.update',
			label: 'Name and file images',
			description: 'Allow the agent to rename project images and file them under documents.'
		},
		{
			op: 'onto.table.create',
			label: 'Create tables',
			description:
				'Allow the agent to create tables, with columns and rows, in permitted projects.'
		},
		{
			op: 'onto.table.update',
			label: 'Change tables',
			description:
				'Allow the agent to rename tables, change their columns, start AI column fills, and archive tables.'
		},
		{
			op: 'onto.table.rows.update',
			label: 'Edit table rows',
			description: 'Allow the agent to add, change, and delete rows in tables.'
		},
		{
			op: 'onto.project.create',
			label: 'Create projects',
			description: 'Allow the agent to spin up new projects. Use carefully.'
		},
		{
			op: 'onto.project.update',
			label: 'Update projects',
			description: 'Allow the agent to change project fields like name, state, and type.'
		},
		{
			op: 'onto.goal.create',
			label: 'Create goals',
			description: 'Allow the agent to add new goals within permitted projects.'
		},
		{
			op: 'onto.goal.update',
			label: 'Update goals',
			description: 'Allow the agent to edit goal fields within permitted projects.'
		},
		{
			op: 'onto.plan.create',
			label: 'Create plans',
			description: 'Allow the agent to add new plans within permitted projects.'
		},
		{
			op: 'onto.plan.update',
			label: 'Update plans',
			description: 'Allow the agent to edit plan fields within permitted projects.'
		},
		{
			op: 'onto.milestone.create',
			label: 'Create milestones',
			description: 'Allow the agent to add new milestones within permitted projects.'
		},
		{
			op: 'onto.milestone.update',
			label: 'Update milestones',
			description: 'Allow the agent to edit milestone fields.'
		},
		{
			op: 'onto.risk.create',
			label: 'Create risks',
			description: 'Allow the agent to add new risks within permitted projects.'
		},
		{
			op: 'onto.risk.update',
			label: 'Update risks',
			description: 'Allow the agent to edit risk fields.'
		},
		{
			op: 'onto.edge.link',
			label: 'Link entities',
			description: 'Allow the agent to create graph relationships between permitted entities.'
		},
		{
			op: 'onto.edge.unlink',
			label: 'Unlink entities',
			description: 'Allow the agent to remove graph relationships in permitted projects.'
		},
		{
			op: 'knowledge.record',
			label: 'Save to your knowledge',
			description:
				'Allow the agent to save people, companies, channels and cited facts to your private knowledge.'
		}
		// Paid research (knowledge.enrich) is never offered: only the person starts it, in
		// BuildOS (DJ, 2026-11-18).
	];

	type PermissionBundleId = 'read_only' | 'author_docs_tasks' | 'full_write' | 'custom';

	type PermissionBundle = {
		id: PermissionBundleId;
		label: string;
		description: string;
		scopeMode: BuildosAgentScopeMode;
		writeOps: BuildosAgentAllowedOp[];
	};

	const PERMISSION_BUNDLES: PermissionBundle[] = [
		{
			id: 'read_only',
			label: 'Read only',
			description: 'Agent can read projects, tasks, and documents. No writes.',
			scopeMode: 'read_only',
			writeOps: []
		},
		{
			id: 'author_docs_tasks',
			label: 'Author docs + tasks (recommended default)',
			description:
				'Recommended for Claude Code, Cursor, ChatGPT, and most AI tools. Create/update documents and tasks.',
			scopeMode: 'read_write',
			writeOps: [...OPENCLAW_DEFAULT_WRITE_OPS] as BuildosAgentAllowedOp[]
		},
		{
			id: 'full_write',
			label: 'Full read/write',
			description: 'Every exposed write op. Use for trusted automations you control.',
			scopeMode: 'read_write',
			// Every write a key can hold: paid research is user-only, never on a key.
			writeOps: BUILDOS_AGENT_WRITE_OPS.filter(
				(op) => op !== 'knowledge.enrich'
			) as BuildosAgentAllowedOp[]
		}
	];
	const USAGE_PERIODS: BuildosAgentUsagePeriod[] = ['day', 'week', 'month'];

	let { onsuccess, onerror }: Props = $props();

	let loading = $state(false);
	let saving = $state(false);
	let copiedId = $state<string | null>(null);
	let copyTimeout: ReturnType<typeof setTimeout> | null = null;
	let buildosAgent = $state<BuildosAgentIdentitySummary | null>(null);
	let callers = $state<BuildosAgentCallerSummary[]>([]);
	let availableProjects = $state<BuildosAgentAvailableProject[]>([]);
	let latestProvisioned = $state<BuildosAgentCallerProvisionResponse | null>(null);
	let pendingRevokeCaller = $state<BuildosAgentCallerSummary | null>(null);
	let revokingCallerId = $state<string | null>(null);
	let pendingBulkRevoke = $state<BuildosAgentCallerSummary[] | null>(null);
	let bulkRevoking = $state(false);
	let sharedProjectsSavingId = $state<string | null>(null);

	/** Unused for 3 months, or never used two weeks after it was made. */
	const IDLE_AFTER_MS = 90 * 86_400_000;
	const NEVER_USED_GRACE_MS = 14 * 86_400_000;
	function isIdleCaller(caller: BuildosAgentCallerSummary, now = Date.now()): boolean {
		const lastUsed = caller.last_used_at ? Date.parse(caller.last_used_at) : Number.NaN;
		if (Number.isFinite(lastUsed)) return now - lastUsed > IDLE_AFTER_MS;
		const created = Date.parse(caller.created_at);
		return Number.isFinite(created) && now - created > NEVER_USED_GRACE_MS;
	}
	const revokedCallers = $derived(callers.filter((caller) => caller.status === 'revoked'));
	const idleCallers = $derived(
		callers.filter((caller) => caller.status !== 'revoked' && isIdleCaller(caller))
	);
	const activeCallers = $derived(
		callers.filter((caller) => caller.status !== 'revoked' && !isIdleCaller(caller))
	);
	let rotatingCallerId = $state<string | null>(null);
	let editingCaller = $state<BuildosAgentCallerSummary | null>(null);

	// Memoized lookup: caller.id -> (period -> trend). Built once whenever callers list
	// changes, so usageTrend() doesn't do a linear scan per caller per render.
	let trendIndex = $derived.by(() => {
		const map = new Map<
			string,
			Map<
				BuildosAgentUsagePeriod,
				NonNullable<BuildosAgentCallerSummary['usage']>['trends'][number]
			>
		>();
		for (const c of callers ?? []) {
			const inner = new Map<
				BuildosAgentUsagePeriod,
				NonNullable<BuildosAgentCallerSummary['usage']>['trends'][number]
			>();
			for (const t of c.usage?.trends ?? []) {
				inner.set(t.period, t);
			}
			map.set(c.id, inner);
		}
		return map;
	});

	// Modal state
	let showGenerateModal = $state(false);
	let showKeyCreatedModal = $state(false);

	// Form state
	let selectedProfileId = $state<AgentClientProfileId>('custom-http');
	let customProvider = $state('');
	let installationName = $state('');
	let selectedProjectIds = $state<string[]>([]);
	let projectScopeMode = $state<BuildosAgentProjectScopeMode>('all_unrestricted');
	let scopeMode = $state<BuildosAgentScopeMode>('read_only');
	let selectedWriteOps = $state<BuildosAgentAllowedOp[]>([]);
	let showAdvancedPermissions = $state(false);
	/** Opt-in `knowledge.contacts`: people's phone, email, address, birthday and notes. */
	let shareContacts = $state(false);

	let activeBundleId = $derived(detectBundleId(scopeMode, selectedWriteOps));
	let selectedProfile = $derived(getAgentClientProfile(selectedProfileId));

	function detectBundleId(
		mode: BuildosAgentScopeMode,
		writeOps: BuildosAgentAllowedOp[]
	): PermissionBundleId {
		for (const bundle of PERMISSION_BUNDLES) {
			if (bundle.scopeMode !== mode) continue;
			if (bundle.writeOps.length !== writeOps.length) continue;
			const bundleSet = new Set(bundle.writeOps);
			if (writeOps.every((op) => bundleSet.has(op))) {
				return bundle.id;
			}
		}
		return 'custom';
	}

	function applyBundle(bundle: PermissionBundle) {
		scopeMode = bundle.scopeMode;
		selectedWriteOps = [...bundle.writeOps];
		if (bundle.id === 'read_only') {
			showAdvancedPermissions = false;
		}
	}

	let projectChoices = $derived(
		projectScopeMode === 'selected'
			? availableProjects
			: availableProjects.filter(
					(project) =>
						project.is_shared ||
						project.external_agent_access === 'restricted' ||
						selectedProjectIds.includes(project.id)
				)
	);
	let allProjectsSelected = $derived(
		projectChoices.length > 0 &&
			projectChoices.every((project) => selectedProjectIds.includes(project.id))
	);
	// "Select All" in selected mode freezes today's list; new projects stay invisible.
	let selectedModeCoversEverything = $derived(
		projectScopeMode === 'selected' &&
			availableProjects.some((project) => isInheritedByAllMode(project)) &&
			availableProjects
				.filter((project) => isInheritedByAllMode(project))
				.every((project) => selectedProjectIds.includes(project.id))
	);

	function isInheritedByAllMode(project: BuildosAgentAvailableProject): boolean {
		return !project.is_shared && project.external_agent_access !== 'restricted';
	}

	function switchToAllStandardProjects() {
		projectScopeMode = 'all_unrestricted';
		pruneInheritedSelections();
	}

	// All mode already includes owned standard projects; keeping them as explicit
	// grants would only preserve access if a project is later restricted.
	function pruneInheritedSelections() {
		const inheritedIds = new Set(
			availableProjects
				.filter((project) => isInheritedByAllMode(project))
				.map((project) => project.id)
		);
		selectedProjectIds = selectedProjectIds.filter((id) => !inheritedIds.has(id));
	}

	onMount(() => {
		void loadCallers();
	});

	function getErrorMessage(payload: unknown): string {
		if (payload && typeof payload === 'object') {
			const candidate = payload as {
				error?: string | { message?: string };
				message?: string;
			};

			if (typeof candidate.error === 'string') {
				return candidate.error;
			}

			if (candidate.error && typeof candidate.error === 'object') {
				const nestedMessage = candidate.error.message;
				if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
					return nestedMessage;
				}
			}

			if (typeof candidate.message === 'string' && candidate.message.trim()) {
				return candidate.message;
			}
		}

		return 'Request failed';
	}

	async function parseResponse<T>(response: Response): Promise<T> {
		const payload = await response.json().catch(() => null);

		if (!response.ok) {
			throw new Error(getErrorMessage(payload));
		}

		if (payload?.success === true && 'data' in payload) {
			return payload.data as T;
		}

		return payload as T;
	}

	function normalizeProvider(value: string): string {
		return value.trim().toLowerCase();
	}

	function isValidProvider(provider: string): boolean {
		return /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/.test(provider);
	}

	function currentProvider(): string {
		const profile = getAgentClientProfile(selectedProfileId);
		return profile.customProvider ? normalizeProvider(customProvider) : profile.provider;
	}

	function requireValidProvider(provider: string): string {
		if (!isValidProvider(provider)) {
			throw new Error(
				'Provider key must use lowercase letters, numbers, hyphens, or underscores'
			);
		}

		return provider;
	}

	function slugify(value: string): string {
		return value
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 48);
	}

	function buildCallerKey(provider: string, name: string): string {
		const slug = slugify(name);
		if (!slug) {
			throw new Error('Installation name is required');
		}

		return buildCallerKeyForProfile({
			profileId: selectedProfileId,
			provider,
			slug
		});
	}

	function displayProvider(provider: string): string {
		const profile = AGENT_CLIENT_PROFILES.find((candidate) => candidate.provider === provider);
		if (profile) return profile.label;
		return provider
			.split(/[-_:]/g)
			.filter(Boolean)
			.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
			.join(' ');
	}

	function profileForCaller(caller: BuildosAgentCallerSummary) {
		return getAgentClientProfile(inferAgentClientProfileId(caller.provider, caller.metadata));
	}

	function isOAuthConnectorCaller(caller: BuildosAgentCallerSummary): boolean {
		return caller.metadata?.auth_scheme === 'oauth' || caller.caller_key.startsWith('oauth:');
	}

	function installationDisplayName(caller: BuildosAgentCallerSummary): string {
		const metadataName = caller.metadata?.installation_name;
		if (typeof metadataName === 'string' && metadataName.trim()) {
			return metadataName.trim();
		}

		return caller.caller_key.split(':').at(-1)?.replace(/-/g, ' ') || caller.caller_key;
	}

	function unavailableProjectCount(caller: BuildosAgentCallerSummary): number {
		return Math.max(0, caller.unavailable_project_count ?? 0);
	}

	function projectCountLabel(count: number): string {
		return `${count} project${count === 1 ? '' : 's'}`;
	}

	function unavailableProjectSuffix(caller: BuildosAgentCallerSummary): string {
		const count = unavailableProjectCount(caller);
		return count > 0 ? ` + ${projectCountLabel(count)} unavailable` : '';
	}

	function filterAvailableProjectIds(projectIds: string[]): string[] {
		const availableProjectIds = new Set(availableProjects.map((project) => project.id));
		return projectIds.filter((projectId) => availableProjectIds.has(projectId));
	}

	function scopeLabel(caller: BuildosAgentCallerSummary): string {
		const unavailableSuffix = unavailableProjectSuffix(caller);

		if (caller.project_scope_mode === 'all_unrestricted') {
			const explicitCount = caller.allowed_project_ids?.length ?? 0;
			return explicitCount > 0
				? `All standard + ${projectCountLabel(explicitCount)} explicit`
				: 'All standard projects';
		}

		if (!caller.allowed_project_ids || caller.allowed_project_ids.length === 0) {
			return unavailableProjectCount(caller) > 0
				? `${projectCountLabel(unavailableProjectCount(caller))} unavailable`
				: 'No projects';
		}

		if (caller.allowed_project_ids.length === 1) {
			const project = availableProjects.find(
				(entry) => entry.id === caller.allowed_project_ids?.[0]
			);
			return `${project?.name || '1 project'}${unavailableSuffix}`;
		}

		return `${projectCountLabel(caller.allowed_project_ids.length)}${unavailableSuffix}`;
	}

	function accessModeLabel(caller: BuildosAgentCallerSummary): string {
		return caller.scope_mode === 'read_write' ? 'Read & write' : 'Read only';
	}

	function selectedAllowedOps(): BuildosAgentAllowedOp[] | undefined {
		const contacts: BuildosAgentAllowedOp[] = shareContacts ? ['knowledge.contacts'] : [];
		if (scopeMode === 'read_only') {
			// Default read ops unless the key also opts in to contact details.
			return contacts.length ? [...BUILDOS_AGENT_READ_OPS, ...contacts] : undefined;
		}

		return [...BUILDOS_AGENT_READ_OPS, ...contacts, ...selectedWriteOps];
	}

	function enabledWriteOps(caller: BuildosAgentCallerSummary): BuildosAgentAllowedOp[] {
		return (caller.allowed_ops ?? []).filter((op) =>
			(BUILDOS_AGENT_WRITE_OPS as readonly string[]).includes(op)
		) as BuildosAgentAllowedOp[];
	}

	function writePermissionLabels(caller: BuildosAgentCallerSummary): string[] {
		return enabledWriteOps(caller).map(
			(op) => WRITE_PERMISSION_OPTIONS.find((option) => option.op === op)?.label ?? op
		);
	}

	function toggleWriteOp(op: BuildosAgentAllowedOp) {
		if (selectedWriteOps.includes(op)) {
			selectedWriteOps = selectedWriteOps.filter((entry) => entry !== op);
			return;
		}

		selectedWriteOps = [...selectedWriteOps, op];
	}

	function toggleProject(projectId: string) {
		if (selectedProjectIds.includes(projectId)) {
			selectedProjectIds = selectedProjectIds.filter((id) => id !== projectId);
			return;
		}

		selectedProjectIds = [...selectedProjectIds, projectId];
	}

	function toggleAllProjects() {
		if (allProjectsSelected) {
			const choiceIds = new Set(projectChoices.map((project) => project.id));
			selectedProjectIds = selectedProjectIds.filter((id) => !choiceIds.has(id));
		} else {
			selectedProjectIds = Array.from(
				new Set([...selectedProjectIds, ...projectChoices.map((project) => project.id)])
			);
		}
	}

	function clearForm() {
		editingCaller = null;
		shareContacts = false;
		installationName = '';
		selectedProjectIds = [];
		projectScopeMode = 'all_unrestricted';
		selectedProfileId = 'custom-http';
		customProvider = '';
		const defaultBundle = PERMISSION_BUNDLES.find(
			(bundle) => bundle.id === 'author_docs_tasks'
		);
		if (defaultBundle) {
			scopeMode = defaultBundle.scopeMode;
			selectedWriteOps = [...defaultBundle.writeOps];
		} else {
			scopeMode = 'read_only';
			selectedWriteOps = [];
		}
		showAdvancedPermissions = false;
	}

	function openGenerateModal() {
		clearForm();
		showGenerateModal = true;
	}

	function openEditModal(caller: BuildosAgentCallerSummary) {
		editingCaller = caller;
		selectedProfileId = inferAgentClientProfileId(caller.provider, caller.metadata);
		customProvider = selectedProfileId === 'custom-http' ? caller.provider : '';
		installationName = installationDisplayName(caller);
		selectedProjectIds = filterAvailableProjectIds(caller.allowed_project_ids ?? []);
		projectScopeMode = caller.project_scope_mode;
		scopeMode = caller.scope_mode;
		selectedWriteOps = enabledWriteOps(caller);
		shareContacts = (caller.allowed_ops ?? []).includes('knowledge.contacts');
		showGenerateModal = true;
	}

	function provisionRequestForCaller(
		caller: BuildosAgentCallerSummary
	): BuildosAgentCallerProvisionRequest {
		return {
			provider: caller.provider,
			caller_key: caller.caller_key,
			scope_mode: caller.scope_mode,
			allowed_ops:
				caller.scope_mode === 'read_write' ||
				(caller.allowed_ops ?? []).includes('knowledge.contacts')
					? caller.allowed_ops
					: undefined,
			project_scope_mode: caller.project_scope_mode,
			allowed_project_ids: filterAvailableProjectIds(caller.allowed_project_ids ?? []),
			metadata: {
				...(caller.metadata ?? {}),
				client_profile_id: inferAgentClientProfileId(caller.provider, caller.metadata)
			}
		};
	}

	async function loadCallers() {
		loading = true;

		try {
			const response = await fetch('/api/agent-call/callers');
			const payload = await parseResponse<BuildosAgentCallerListResponse>(response);
			buildosAgent = payload.buildos_agent;
			callers = payload.callers;
			availableProjects = payload.available_projects ?? [];
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to load agent keys';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			loading = false;
		}
	}

	async function refreshAgentConnectionStatus() {
		try {
			await invalidate('app:agent-connections');
		} catch (error) {
			console.warn('Failed to refresh agent connection status:', error);
		}
	}

	function markCopied(id: string) {
		copiedId = id;
		if (copyTimeout) clearTimeout(copyTimeout);
		copyTimeout = setTimeout(() => {
			if (copiedId === id) {
				copiedId = null;
			}
			copyTimeout = null;
		}, 2000);
	}

	onDestroy(() => {
		if (copyTimeout) {
			clearTimeout(copyTimeout);
			copyTimeout = null;
		}
	});

	async function writeToClipboard(id: string, text: string): Promise<boolean> {
		if (!browser) return false;

		try {
			await navigator.clipboard.writeText(text);
			markCopied(id);
			return true;
		} catch {
			return false;
		}
	}

	async function copyToClipboard(id: string, text: string, successMessage: string) {
		const didCopy = await writeToClipboard(id, text);

		if (didCopy) {
			toastService.success(successMessage);
		} else {
			toastService.error('Failed to copy to clipboard');
		}
	}

	function envSnippet(provisioned: BuildosAgentCallerProvisionResponse): string {
		const origin = buildosBaseUrl();

		return buildBuildosEnvBlock({
			baseUrl: origin,
			bearerToken: provisioned.credentials.bearer_token,
			calleeHandle: provisioned.buildos_agent.handle,
			callerKey: provisioned.caller.caller_key
		});
	}

	function buildosBaseUrl(): string {
		return browser ? window.location.origin : page.url.origin;
	}

	function mcpEndpointUrl(): string {
		return `${buildosBaseUrl()}/mcp/buildos`;
	}

	function gatewayEndpointUrl(): string {
		return `${buildosBaseUrl()}/api/agent-call/buildos`;
	}

	function claudeCodeAuthSnippet(): string {
		return buildMcpQuickConnect('claude-code', '<BUILDOS_AGENT_TOKEN>').value;
	}

	function openClawAuthSnippet(token = '<BUILDOS_AGENT_TOKEN>', callerKey?: string): string {
		return buildOpenClawQuickConnect({
			token,
			calleeHandle: buildosAgent?.handle ?? '<BUILDOS_CALLEE_HANDLE>',
			callerKey: callerKey ?? 'openclaw:workspace:<installation-name>'
		}).value;
	}

	function requestedScopeForCaller(caller: BuildosAgentCallerSummary): Record<string, unknown> {
		const scope: Record<string, unknown> = {
			mode: caller.scope_mode
		};

		if (caller.allowed_project_ids && caller.allowed_project_ids.length > 0) {
			scope.project_ids = caller.allowed_project_ids;
		}

		if (caller.allowed_ops && caller.allowed_ops.length > 0) {
			scope.allowed_ops = caller.allowed_ops;
		}

		return scope;
	}

	function projectScopeDescription(caller: BuildosAgentCallerSummary): string {
		const explicitNames = (caller.allowed_project_ids ?? []).map(projectName).join(', ');
		const unavailableCount = unavailableProjectCount(caller);
		const unavailableNote =
			unavailableCount > 0
				? `; ${projectCountLabel(unavailableCount)} no longer available in your workspace`
				: '';

		if (caller.project_scope_mode === 'all_unrestricted') {
			const explicitNote = explicitNames ? `, plus ${explicitNames}` : '';
			return `All of my standard BuildOS projects, including ones I create later${explicitNote}${unavailableNote}`;
		}

		if (!explicitNames) {
			return unavailableCount > 0
				? `${projectCountLabel(unavailableCount)} no longer available in your workspace`
				: 'No projects yet';
		}

		return `Only ${explicitNames}${unavailableNote}`;
	}

	function allowedOpsDescription(caller: BuildosAgentCallerSummary): string {
		if (!caller.allowed_ops || caller.allowed_ops.length === 0) {
			return 'Default read operations';
		}

		return caller.allowed_ops.join(', ');
	}

	function buildAgentConnectionPrompt(params: {
		caller: BuildosAgentCallerSummary;
		calleeHandle: string;
		bearerToken: string;
		includeKey: boolean;
	}): string {
		const baseUrl = buildosBaseUrl();
		const gatewayUrl = `${baseUrl}/api/agent-call/buildos`;
		const authHeaderToken = params.includeKey ? params.bearerToken : '<BUILDOS_AGENT_TOKEN>';
		const profile = profileForCaller(params.caller);
		const dialRequest = {
			method: 'call.dial',
			params: {
				callee_handle: params.calleeHandle,
				client: {
					provider: params.caller.provider,
					caller_key: params.caller.caller_key
				},
				requested_scope: requestedScopeForCaller(params.caller)
			}
		};
		const listRequest = {
			method: 'tools/list',
			params: {
				call_id: '<CALL_ID_FROM_CALL_DIAL>'
			}
		};

		return [
			`Connect ${profile.label} to my BuildOS agent.`,
			'',
			'BuildOS config:',
			`BUILDOS_BASE_URL=${baseUrl}`,
			`BUILDOS_AGENT_TOKEN=${params.bearerToken}`,
			`BUILDOS_CALLEE_HANDLE=${params.calleeHandle}`,
			`BUILDOS_CALLER_KEY=${params.caller.caller_key}`,
			`BUILDOS_CALLER_PROVIDER=${params.caller.provider}`,
			'',
			`Client profile: ${profile.label}`,
			`Credential storage: ${profile.credentialDelivery}`,
			`Token handling: ${profile.secretHandlingNote}`,
			'',
			params.includeKey
				? 'The BuildOS token is included above. Treat it as a secret: do not print it, summarize it, or store it in normal chat memory.'
				: 'Replace <BUILDOS_AGENT_TOKEN> with the BuildOS Agent Key before making requests. Treat it as a secret: do not print it, summarize it, or store it in normal chat memory.',
			'',
			'Connection target:',
			`POST ${gatewayUrl}`,
			`Header: Authorization: Bearer ${authHeaderToken}`,
			'Header: Content-Type: application/json',
			'',
			'First request:',
			JSON.stringify(dialRequest, null, 2),
			'',
			'If the call is accepted, save response.call.id as CALL_ID, then list tools:',
			JSON.stringify(listRequest, null, 2),
			'',
			'Operating rules:',
			`- Requested scope: ${params.caller.scope_mode}.`,
			`- Project scope: ${projectScopeDescription(params.caller)}.`,
			`- Allowed ops: ${allowedOpsDescription(params.caller)}.`,
			'- Use the direct tool names returned by tools/list for BuildOS reads and writes.',
			'- When working inside an existing project, call get_onto_project_status first if tools/list returned it. Treat it like git status for BuildOS: a current snapshot with the project description, counts, collaborators, recent changes, due-soon work, and upcoming events.',
			'- If a project I mention is missing, or a tool fails with reason project_not_granted_to_connector, give me the grant_url from the response so I can approve access, then retry. Do not guess project ids.',
			'- Use tool_search only when the exact BuildOS tool is unknown.',
			'- Use tool_schema when write arguments are uncertain, then call the returned direct tool_name.',
			'- Do not perform writes unless I explicitly ask you to.',
			'- For a connection ping, stop after call.dial and tools/list, then tell me BuildOS is connected and list up to 5 available tool names.',
			'- When finished with the session, call call.hangup with the CALL_ID.'
		].join('\n');
	}

	function agentConnectionPromptForProvisioned(
		provisioned: BuildosAgentCallerProvisionResponse,
		includeKey: boolean
	): string {
		return buildAgentConnectionPrompt({
			caller: provisioned.caller,
			calleeHandle: provisioned.buildos_agent.handle,
			bearerToken: includeKey
				? provisioned.credentials.bearer_token
				: '<BUILDOS_AGENT_TOKEN>',
			includeKey
		});
	}

	function agentConnectionPromptForCaller(caller: BuildosAgentCallerSummary): string {
		return buildAgentConnectionPrompt({
			caller,
			calleeHandle: buildosAgent?.handle ?? '<BUILDOS_CALLEE_HANDLE>',
			bearerToken: '<BUILDOS_AGENT_TOKEN>',
			includeKey: false
		});
	}

	function bootstrapPrompt(provisioned: BuildosAgentCallerProvisionResponse): string | null {
		return provisioned.bootstrap?.paste_prompt ?? null;
	}

	function bootstrapUrl(provisioned: BuildosAgentCallerProvisionResponse): string | null {
		return provisioned.bootstrap?.instructions_url ?? null;
	}

	function bootstrapProfile(provisioned: BuildosAgentCallerProvisionResponse) {
		return profileForCaller(provisioned.caller);
	}

	type McpQuickConnect = {
		label: string;
		language: string;
		value: string;
		note: string;
	};

	/**
	 * The single, prominent "connect via MCP" command for a profile. BuildOS's MCP
	 * endpoint (/mcp/buildos) accepts both OAuth (browser, zero-paste) and the
	 * static agent key below (header config for local clients). This returns the
	 * cleanest copy-paste form per client.
	 */
	function mcpQuickConnect(
		provisioned: BuildosAgentCallerProvisionResponse,
		includeKey: boolean
	): McpQuickConnect {
		const token = includeKey ? provisioned.credentials.bearer_token : '<BUILDOS_AGENT_TOKEN>';
		const profileId = bootstrapProfile(provisioned).id;

		if (profileId === 'openclaw') {
			return buildOpenClawQuickConnect({
				token,
				calleeHandle: provisioned.buildos_agent.handle,
				callerKey: provisioned.caller.caller_key
			});
		}

		return buildMcpQuickConnect(profileId, token);
	}

	function mcpQuickConnectForCaller(caller: BuildosAgentCallerSummary): McpQuickConnect {
		// Existing keys never expose the secret again, so always use the placeholder.
		const profileId = profileForCaller(caller).id;

		if (profileId === 'openclaw') {
			return buildOpenClawQuickConnect({
				token: '<BUILDOS_AGENT_TOKEN>',
				calleeHandle: buildosAgent?.handle ?? '<BUILDOS_CALLEE_HANDLE>',
				callerKey: caller.caller_key
			});
		}

		return buildMcpQuickConnect(profileId, '<BUILDOS_AGENT_TOKEN>');
	}

	function buildMcpQuickConnect(profileId: AgentClientProfileId, token: string): McpQuickConnect {
		const mcpUrl = mcpEndpointUrl();

		switch (profileId) {
			case 'claude-code':
				return {
					label: 'Add to Claude Code',
					language: 'bash',
					value: `claude mcp add --transport http buildos ${mcpUrl} --header "Authorization: Bearer ${token}"`,
					note: 'Run this in your terminal, then restart Claude Code. Prefer no pasted key? Run it without --header and approve BuildOS in the browser (OAuth).'
				};
			case 'codex-cli':
				return {
					label: 'Add to Codex — ~/.codex/config.toml',
					language: 'toml',
					value: [
						'[mcp_servers.buildos]',
						`url = "${mcpUrl}"`,
						'bearer_token_env_var = "BUILDOS_AGENT_TOKEN"'
					].join('\n'),
					note: 'Set BUILDOS_AGENT_TOKEN in your environment to the key above, then restart Codex.'
				};
			case 'claude-browser':
			case 'chatgpt-developer-mode':
				return {
					label: 'Add as a remote MCP connector',
					language: 'text',
					value: mcpUrl,
					note: 'Add this URL as a custom connector and approve BuildOS in the browser. Browser clients authenticate with OAuth — no key pasting needed.'
				};
			default:
				return {
					label: 'Connect any MCP client',
					language: 'text',
					value: `URL:    ${mcpUrl}\nHeader: Authorization: Bearer ${token}`,
					note: 'Point any streamable-HTTP MCP client at this URL with the bearer header. Browser-based clients can connect to the same URL with OAuth instead.'
				};
		}
	}

	function buildOpenClawQuickConnect(params: {
		token: string;
		calleeHandle: string;
		callerKey: string;
	}): McpQuickConnect {
		return {
			label: 'Add to OpenClaw secrets',
			language: 'env',
			value: [
				buildBuildosEnvBlock({
					baseUrl: buildosBaseUrl(),
					bearerToken: params.token,
					calleeHandle: params.calleeHandle,
					callerKey: params.callerKey
				}),
				`BUILDOS_MCP_URL=${mcpEndpointUrl()}`,
				`BUILDOS_GATEWAY_URL=${gatewayEndpointUrl()}`
			].join('\n'),
			note: 'Store this in OpenClaw env, SecretRef, or plugin config. OpenClaw authenticates by sending the BuildOS agent key as a bearer token; do not paste it into chat.'
		};
	}

	function mcpQuickConnectIncludesSecret(
		provisioned: BuildosAgentCallerProvisionResponse
	): boolean {
		// Connector (OAuth) profiles never embed the key in the command.
		const profileId = bootstrapProfile(provisioned).id;
		return profileId !== 'claude-browser' && profileId !== 'chatgpt-developer-mode';
	}

	async function provisionCaller() {
		if (saving) return;

		let provider: string;
		let callerKey: string;
		let metadata: Record<string, unknown>;
		let allowedProjectIds: string[] | undefined;
		let allowedOps: BuildosAgentAllowedOp[] | undefined;
		const existingCaller = editingCaller;

		try {
			if (existingCaller) {
				provider = existingCaller.provider;
				callerKey = existingCaller.caller_key;
				metadata = {
					...(existingCaller.metadata ?? {}),
					client_profile_id: selectedProfileId,
					installation_name:
						installationName.trim() || installationDisplayName(existingCaller)
				};
			} else {
				provider = requireValidProvider(currentProvider());
				if (!provider) {
					throw new Error('Provider is required');
				}
				if (!installationName.trim()) {
					throw new Error('Installation name is required');
				}
				callerKey = buildCallerKey(provider, installationName);
				metadata = {
					client_profile_id: selectedProfileId,
					installation_name: installationName.trim()
				};
			}

			const availableSelectedProjectIds = filterAvailableProjectIds(selectedProjectIds);
			allowedProjectIds = availableSelectedProjectIds;

			if (scopeMode === 'read_write' && selectedWriteOps.length === 0) {
				throw new Error(
					'Choose at least one write permission or switch the key to read only'
				);
			}

			allowedOps = selectedAllowedOps();
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Invalid agent configuration';
			toastService.error(message);
			onerror?.({ message });
			return;
		}

		saving = true;

		try {
			const editingOAuthConnector = existingCaller && isOAuthConnectorCaller(existingCaller);
			const response = await fetch('/api/agent-call/callers', {
				method: editingOAuthConnector ? 'PATCH' : 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					...(editingOAuthConnector ? { caller_id: existingCaller.id } : {}),
					provider,
					caller_key: callerKey,
					scope_mode: scopeMode,
					allowed_ops: allowedOps,
					project_scope_mode: projectScopeMode,
					allowed_project_ids: allowedProjectIds,
					metadata
				})
			});

			if (!editingOAuthConnector) {
				latestProvisioned =
					await parseResponse<BuildosAgentCallerProvisionResponse>(response);
			} else {
				await parseResponse<{ caller: BuildosAgentCallerSummary }>(response);
			}
			await loadCallers();
			await refreshAgentConnectionStatus();

			const message = editingOAuthConnector
				? `Updated connector permissions for ${installationDisplayName(existingCaller)}.`
				: existingCaller
					? `Updated permissions and rotated the BuildOS key for ${installationDisplayName(existingCaller)}.`
					: 'Generated a new BuildOS agent key.';
			toastService.success(message);
			onsuccess?.({ message });
			showGenerateModal = false;
			showKeyCreatedModal = !editingOAuthConnector;
		} catch (error) {
			const message =
				error instanceof Error ? error.message : 'Failed to provision agent key';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			saving = false;
		}
	}

	async function rotateAndShowKey(caller: BuildosAgentCallerSummary) {
		if (saving || rotatingCallerId) return;

		if (unavailableProjectCount(caller) > 0) {
			openEditModal(caller);
			toastService.warning('Review the available project scope before rotating this key.');
			return;
		}

		rotatingCallerId = caller.id;
		editingCaller = caller;

		try {
			const response = await fetch('/api/agent-call/callers', {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(provisionRequestForCaller(caller))
			});

			const payload = await parseResponse<BuildosAgentCallerProvisionResponse>(response);
			latestProvisioned = payload;
			await loadCallers();
			await refreshAgentConnectionStatus();

			const didCopy = await writeToClipboard(
				'latest-token',
				payload.credentials.bearer_token
			);
			const action = caller.status === 'revoked' ? 'Reissued' : 'Rotated';
			const message = didCopy
				? `${action} and copied the BuildOS key for ${installationDisplayName(caller)}.`
				: `${action} the BuildOS key for ${installationDisplayName(caller)}. Copy it from the modal.`;
			toastService.success(message);
			onsuccess?.({ message });
			showKeyCreatedModal = true;
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to rotate agent key';
			toastService.error(message);
			onerror?.({ message });
			editingCaller = null;
		} finally {
			rotatingCallerId = null;
		}
	}

	async function revokeCaller() {
		if (!pendingRevokeCaller || revokingCallerId) return;

		revokingCallerId = pendingRevokeCaller.id;

		try {
			const response = await fetch('/api/agent-call/callers', {
				method: 'DELETE',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					caller_id: pendingRevokeCaller.id
				})
			});

			await parseResponse(response);
			const message = `Revoked ${installationDisplayName(pendingRevokeCaller)}.`;
			toastService.success(message);
			onsuccess?.({ message });
			await loadCallers();
			await refreshAgentConnectionStatus();
		} catch (error) {
			const message = error instanceof Error ? error.message : 'Failed to revoke agent key';
			toastService.error(message);
			onerror?.({ message });
		} finally {
			revokingCallerId = null;
			pendingRevokeCaller = null;
		}
	}

	async function revokeIdleCallers() {
		const targets = pendingBulkRevoke ?? [];
		if (targets.length === 0 || bulkRevoking) return;
		bulkRevoking = true;
		let failed = 0;
		for (const caller of targets) {
			try {
				const response = await fetch('/api/agent-call/callers', {
					method: 'DELETE',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ caller_id: caller.id })
				});
				await parseResponse(response);
			} catch {
				failed += 1;
			}
		}
		bulkRevoking = false;
		pendingBulkRevoke = null;
		const done = targets.length - failed;
		if (done > 0) {
			const message = `Disconnected ${done} unused ${done === 1 ? 'connection' : 'connections'}.`;
			toastService.success(message);
			onsuccess?.({ message });
		}
		if (failed > 0) {
			const message = `${failed} couldn't be disconnected. Try again.`;
			toastService.error(message);
			onerror?.({ message });
		}
		await loadCallers();
		await refreshAgentConnectionStatus();
	}

	async function toggleSharedProjects(caller: BuildosAgentCallerSummary) {
		if (sharedProjectsSavingId) return;
		const enabled = caller.include_shared_projects !== true;
		sharedProjectsSavingId = caller.id;
		try {
			const response = await fetch('/api/agent-call/callers/shared-projects', {
				method: 'PATCH',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ caller_id: caller.id, enabled })
			});
			await parseResponse(response);
			callers = callers.map((row) =>
				row.id === caller.id ? { ...row, include_shared_projects: enabled } : row
			);
			toastService.success(
				enabled
					? `${installationDisplayName(caller)} can now reach projects shared with you`
					: `${installationDisplayName(caller)} no longer reaches projects shared with you`
			);
		} catch (error) {
			toastService.error(
				error instanceof Error ? error.message : 'Could not update this connection'
			);
		} finally {
			sharedProjectsSavingId = null;
		}
	}

	/** Display-only: turn a structured key like `read_write` into "Read write". */
	function humanizeKey(value: string): string {
		const text = value.replace(/[_.-]+/g, ' ').trim();
		return text ? text.charAt(0).toUpperCase() + text.slice(1) : value;
	}

	function statusLabel(status: string): string {
		if (status === 'trusted') return 'Active';
		return humanizeKey(status);
	}

	function statusDotClass(status: string): string {
		if (status === 'trusted') return 'bg-success';
		if (status === 'pending') return 'bg-warning';
		if (status === 'revoked') return 'bg-muted-foreground/50';
		return 'bg-destructive';
	}

	function activityStatusDotClass(status: string): string {
		if (status === 'failed') return 'bg-destructive';
		if (status === 'pending') return 'bg-warning';
		return 'bg-muted-foreground/50';
	}

	function opLabel(op: string): string {
		return (
			WRITE_PERMISSION_OPTIONS.find((option) => option.op === op)?.label ?? humanizeKey(op)
		);
	}

	function usageTrend(caller: BuildosAgentCallerSummary, period: BuildosAgentUsagePeriod) {
		return trendIndex.get(caller.id)?.get(period) ?? null;
	}

	function periodLabel(period: BuildosAgentUsagePeriod): string {
		if (period === 'day') return '24h';
		if (period === 'week') return '7d';
		return '30d';
	}

	function recentWriteCount(caller: BuildosAgentCallerSummary, period: BuildosAgentUsagePeriod) {
		return usageTrend(caller, period)?.write_count ?? 0;
	}

	function recentSessionCount(
		caller: BuildosAgentCallerSummary,
		period: BuildosAgentUsagePeriod
	) {
		return usageTrend(caller, period)?.session_count ?? 0;
	}

	function projectName(projectId: string): string {
		return availableProjects.find((project) => project.id === projectId)?.name || projectId;
	}

	function formatTimestamp(value: string | null): string {
		if (!value) return 'Never';
		const parsed = new Date(value);
		if (Number.isNaN(parsed.getTime())) return 'Unknown';
		return parsed.toLocaleString();
	}

	function formatRelativeTimestamp(value: string | null | undefined): string {
		if (!value) return 'Never';
		const parsed = new Date(value);
		const timestamp = parsed.getTime();
		if (Number.isNaN(timestamp)) return 'Unknown';
		const diffMs = Date.now() - timestamp;
		if (diffMs < 60_000) return 'Just now';
		const minutes = Math.floor(diffMs / 60_000);
		if (minutes < 60) return `${minutes}m ago`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h ago`;
		const days = Math.floor(hours / 24);
		if (days < 30) return `${days}d ago`;
		return parsed.toLocaleDateString();
	}

	function eventMetaLabel(event: BuildosAgentUsageEvent): string {
		const parts = [
			event.project_name,
			event.op
				? opLabel(event.op)
				: event.entity_kind
					? humanizeKey(event.entity_kind)
					: null,
			formatRelativeTimestamp(event.occurred_at)
		].filter(Boolean);
		return parts.join(' · ');
	}

	function openUsageDetail(caller: BuildosAgentCallerSummary) {
		goto(`/profile/agent-keys/${caller.id}`);
	}
</script>

<div class="space-y-4 sm:space-y-5">
	<div class="flex flex-wrap items-start gap-3">
		<div class="min-w-0 flex-[1_1_12rem]">
			<h3 class="text-sm font-medium text-foreground sm:text-base">Agents</h3>
			<p class="mt-1 text-xs text-muted-foreground">
				Your connections, what each one reaches, and what it can do there. One key per tool;
				rotate or revoke any time.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<Button
				variant="outline"
				size="sm"
				icon={RefreshCw}
				onclick={loadCallers}
				disabled={loading}
			>
				Refresh
			</Button>
			<Button variant="primary" size="sm" icon={Plus} onclick={openGenerateModal}>
				Connect an agent
			</Button>
		</div>
	</div>

	{#snippet setupGuide()}
		<div class="overflow-hidden rounded-xl border border-border bg-card">
			<div
				class="flex flex-col gap-3 border-b border-border px-4 py-4 sm:flex-row sm:items-start sm:justify-between sm:px-5"
			>
				<div class="space-y-1">
					<h3 class="text-sm font-medium text-foreground">Connect an agent to BuildOS</h3>
					<p class="max-w-3xl text-xs leading-relaxed text-muted-foreground sm:text-sm">
						Generate a BuildOS agent key, store it in the client config, then
						authenticate with
						<code class="rounded bg-muted px-1 py-0.5 text-xs text-foreground"
							>Authorization: Bearer &lt;BUILDOS_AGENT_TOKEN&gt;</code
						>. Use one key per tool so you can rotate or revoke access without touching
						other agents.
					</p>
				</div>
				<a
					href="/docs/connect-agents"
					class="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
				>
					Full setup docs
					<ExternalLink class="h-3.5 w-3.5" />
				</a>
			</div>

			<div
				class="grid divide-y divide-border text-xs text-muted-foreground lg:grid-cols-3 lg:divide-x lg:divide-y-0"
			>
				<div class="space-y-2 px-4 py-4 sm:px-5">
					<div class="text-sm font-medium text-foreground">Claude Code</div>
					<p class="leading-relaxed">
						Add BuildOS as an HTTP MCP server. After generating a key, the confirmation
						modal can copy this command with the key filled in.
					</p>
					<pre
						class="overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 text-xs text-foreground whitespace-pre-wrap"><code
							>{claudeCodeAuthSnippet()}</code
						></pre>
					<div class="flex justify-end">
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'setup-claude-code' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'setup-claude-code',
									claudeCodeAuthSnippet(),
									'Claude Code command copied'
								)}
						>
							{copiedId === 'setup-claude-code' ? 'Copied' : 'Copy'}
						</Button>
					</div>
				</div>

				<div class="space-y-2 px-4 py-4 sm:px-5">
					<div class="text-sm font-medium text-foreground">OpenClaw</div>
					<p class="leading-relaxed">
						Store the BuildOS values in OpenClaw env, SecretRef, or plugin config. The
						connector uses the token against the MCP endpoint or JSON-RPC gateway.
					</p>
					<pre
						class="overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 text-xs text-foreground whitespace-pre-wrap"><code
							>{openClawAuthSnippet()}</code
						></pre>
					<div class="flex justify-end">
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'setup-openclaw' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'setup-openclaw',
									openClawAuthSnippet(),
									'OpenClaw env block copied'
								)}
						>
							{copiedId === 'setup-openclaw' ? 'Copied' : 'Copy'}
						</Button>
					</div>
				</div>

				<div class="space-y-2 px-4 py-4 sm:px-5">
					<div class="text-sm font-medium text-foreground">Browser or remote clients</div>
					<p class="leading-relaxed">
						Use OAuth for Claude.ai, ChatGPT MCP, or other cloud-hosted clients. Add the
						remote connector URL and approve BuildOS in the browser instead of pasting a
						bearer token into chat.
					</p>
					<pre
						class="overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 text-xs text-foreground whitespace-pre-wrap"><code
							>{mcpEndpointUrl()}</code
						></pre>
					<div class="flex justify-end">
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'setup-remote-mcp' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'setup-remote-mcp',
									mcpEndpointUrl(),
									'Remote MCP URL copied'
								)}
						>
							{copiedId === 'setup-remote-mcp' ? 'Copied' : 'Copy'}
						</Button>
					</div>
				</div>
			</div>

			<div class="border-t border-border px-4 py-3 text-xs text-muted-foreground sm:px-5">
				<span class="font-medium text-foreground">Connection check:</span>
				Ask the agent to connect to BuildOS, list your projects, and call
				<code class="rounded bg-muted px-1 py-0.5 text-xs text-foreground"
					>get_onto_project_status</code
				>
				before changing an existing project.
			</div>
		</div>

		<!-- What is this? -->
		<details class="group overflow-hidden rounded-xl border border-border bg-card">
			<summary
				class="flex cursor-pointer list-none items-center justify-between gap-3 px-4 sm:px-5 py-3 text-sm font-medium text-foreground hover:bg-muted/50"
			>
				<span>What is this?</span>
				<ChevronDown
					class="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open:rotate-180"
				/>
			</summary>
			<div
				class="grid gap-3 border-t border-border px-4 sm:px-5 py-4 sm:grid-cols-2 text-xs sm:text-sm text-muted-foreground"
			>
				<div>
					<div class="font-medium text-foreground">What</div>
					<p class="mt-1 leading-relaxed">
						A scoped read/write connection between BuildOS and any AI tool that can call
						HTTP.
					</p>
				</div>
				<div>
					<div class="font-medium text-foreground">Why</div>
					<p class="mt-1 leading-relaxed">
						Your projects live in BuildOS. Your AI tools should read off the same sheet
						of paper instead of starting from zero each session.
					</p>
				</div>
				<div>
					<div class="font-medium text-foreground">How</div>
					<p class="mt-1 leading-relaxed">
						Generate a key, paste it into your tool's config, then tell the agent
						"connect to BuildOS, list my projects."
					</p>
				</div>
				<div>
					<div class="font-medium text-foreground">Safety</div>
					<p class="mt-1 leading-relaxed">
						Per-project scope. Per-op write whitelist. Audit log. Rotate or revoke any
						time. BuildOS stores only a hash; the full key is shown once on generate.
					</p>
				</div>
			</div>
		</details>
	{/snippet}
	{#if callers.length > 0}
		<details class="group rounded-xl border border-border bg-card">
			<summary
				class="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-medium text-foreground hover:bg-muted/50 sm:px-5"
			>
				How to connect another agent
				<ChevronDown
					class="h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open:rotate-180"
				/>
			</summary>
			<div class="space-y-4 border-t border-border p-3 sm:p-4">
				{@render setupGuide()}
			</div>
		</details>
	{:else}
		{@render setupGuide()}
	{/if}

	<!-- Agent Handle -->
	{#if buildosAgent}
		<div
			class="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
		>
			<div class="flex min-w-0 items-center gap-3">
				<Key class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
				<div class="min-w-0">
					<div class="text-xs text-muted-foreground">Your agent handle</div>
					<code class="block truncate text-xs text-foreground">{buildosAgent.handle}</code
					>
				</div>
			</div>
			<Button
				variant="ghost"
				size="sm"
				icon={copiedId === 'callee-handle' ? CircleCheck : Copy}
				onclick={() =>
					copyToClipboard('callee-handle', buildosAgent!.handle, 'Agent handle copied')}
			>
				{copiedId === 'callee-handle' ? 'Copied' : 'Copy'}
			</Button>
		</div>
	{/if}

	<!-- Connected Agents -->
	<SettingsCard
		title="Connected agents"
		icon={Key}
		labelledById="connected-agents-heading"
		bodyClass="space-y-3"
	>
		{#snippet actions()}
			<span class="font-mono text-xs tabular-nums text-muted-foreground">
				{callers.length} key{callers.length === 1 ? '' : 's'}
			</span>
		{/snippet}
		<div
			class="flex items-start gap-3 rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
		>
			<ShieldCheck class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
			<p>
				<span class="font-medium text-foreground">Need the full key?</span>
				For security, BuildOS stores only a hash. Use Rotate and copy to reissue the key, then
				copy the full key from the confirmation window.
			</p>
		</div>

		{#if loading}
			<div
				class="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground text-center"
			>
				Loading
			</div>
		{:else if callers.length === 0}
			<div class="rounded-xl border border-dashed border-border bg-muted/20 p-8 text-center">
				<Key class="mx-auto mb-3 h-5 w-5 text-muted-foreground" aria-hidden="true" />
				<p class="mx-auto max-w-md text-sm text-muted-foreground">
					No agents connected yet. Generate a key for the AI tool you use most — Claude
					Code, Codex, ChatGPT, OpenClaw, Cursor, or anything that can call HTTP.
				</p>
				<div class="mt-4">
					<Button variant="primary" size="sm" icon={Plus} onclick={openGenerateModal}>
						Generate your first key
					</Button>
				</div>
			</div>
		{:else}
			{#snippet callerRow(caller: BuildosAgentCallerSummary)}
				<details
					{@attach staggerIn()}
					class="group min-w-0 overflow-hidden rounded-xl border border-border bg-muted/30"
				>
					<summary class="list-none cursor-pointer p-3 sm:p-4">
						<div
							class="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between"
						>
							<div class="flex min-w-0 items-start gap-3">
								<ChevronDown
									class="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open:rotate-180"
								/>
								<div class="min-w-0 space-y-1">
									<div class="flex flex-wrap items-center gap-x-3 gap-y-1">
										<h4
											class="min-w-0 max-w-full break-words text-sm font-medium text-foreground"
										>
											{installationDisplayName(caller)}
										</h4>
										<span
											class="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
										>
											<span
												class="h-1.5 w-1.5 shrink-0 rounded-full {statusDotClass(
													caller.status
												)}"
												aria-hidden="true"
											></span>
											{statusLabel(caller.status)}
										</span>
										<span class="text-xs text-muted-foreground">
											{displayProvider(caller.provider)}
										</span>
									</div>
									<div
										class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground"
									>
										<span>{accessModeLabel(caller)}</span>
										<span>{scopeLabel(caller)}</span>
										{#if caller.include_shared_projects}
											<span>+ projects shared with you</span>
										{/if}
										<span>
											Last used {formatRelativeTimestamp(caller.last_used_at)}
										</span>
									</div>
								</div>
							</div>
							<div
								class="flex min-w-0 flex-wrap gap-x-3 gap-y-1 font-mono text-xs tabular-nums text-muted-foreground sm:max-w-[48%] sm:justify-end"
							>
								<span>{recentSessionCount(caller, 'week')} sessions / 7d</span>
								<span>{recentWriteCount(caller, 'week')} writes / 7d</span>
								<span>{caller.usage?.project_count ?? 0} projects touched</span>
							</div>
						</div>
					</summary>

					<div class="border-t border-border p-3 sm:p-4 space-y-4">
						{#if caller.status === 'trusted'}
							<div
								class="flex items-start justify-between gap-4 rounded-lg border border-border bg-card p-3"
							>
								<div class="min-w-0 space-y-0.5">
									<p
										id="shared-projects-label-{caller.id}"
										class="text-sm font-medium text-foreground"
									>
										Projects shared with me
									</p>
									<p
										id="shared-projects-hint-{caller.id}"
										class="text-xs text-muted-foreground"
									>
										Let this agent into projects other people share with you.
										Each owner still decides what your agents can do there.
									</p>
								</div>
								<button
									type="button"
									role="switch"
									aria-checked={caller.include_shared_projects === true}
									aria-labelledby="shared-projects-label-{caller.id}"
									aria-describedby="shared-projects-hint-{caller.id}"
									disabled={sharedProjectsSavingId !== null}
									onclick={() => toggleSharedProjects(caller)}
									class="relative mt-0.5 h-7 w-12 shrink-0 rounded-full border transition-colors motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 {caller.include_shared_projects
										? 'border-accent bg-accent'
										: 'border-border-strong bg-muted'}"
								>
									<span
										class="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-background transition-transform motion-reduce:transition-none {caller.include_shared_projects
											? 'translate-x-5'
											: 'translate-x-0'}"
									></span>
								</button>
							</div>
							<div class="rounded-lg border border-border bg-card p-3 space-y-2">
								<div
									class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between"
								>
									<div>
										<div class="text-sm font-medium text-foreground">
											{mcpQuickConnectForCaller(caller).label}
										</div>
										<p class="mt-1 text-xs text-muted-foreground">
											{mcpQuickConnectForCaller(caller).note}
										</p>
									</div>
									<Button
										variant="outline"
										size="sm"
										icon={copiedId === `mcp-cmd-${caller.id}`
											? CircleCheck
											: Copy}
										title="Replace <BUILDOS_AGENT_TOKEN> with the key you saved when you generated it. Browser/OAuth connectors don't need a key."
										onclick={() =>
											copyToClipboard(
												`mcp-cmd-${caller.id}`,
												mcpQuickConnectForCaller(caller).value,
												'Command copied'
											)}
									>
										{copiedId === `mcp-cmd-${caller.id}` ? 'Copied' : 'Copy'}
									</Button>
								</div>
								<pre
									class="overflow-x-auto rounded-lg border border-border bg-muted/30 p-3 text-xs text-foreground whitespace-pre-wrap"><code
										>{mcpQuickConnectForCaller(caller).value}</code
									></pre>
							</div>
						{/if}

						<div class="flex flex-wrap gap-2">
							{#if caller.status === 'trusted'}
								{#if !isOAuthConnectorCaller(caller)}
									<Button
										variant="outline"
										size="sm"
										icon={copiedId === `agent-prompt-${caller.id}`
											? CircleCheck
											: Copy}
										title="Token redacted — paste your stored env value where `<BUILDOS_AGENT_TOKEN>` appears."
										onclick={() =>
											copyToClipboard(
												`agent-prompt-${caller.id}`,
												agentConnectionPromptForCaller(caller),
												'Agent prompt copied'
											)}
									>
										{copiedId === `agent-prompt-${caller.id}`
											? 'Copied'
											: 'Copy prompt'}
									</Button>
								{/if}
							{/if}
							<Button
								variant="outline"
								size="sm"
								icon={BarChart3}
								onclick={() => openUsageDetail(caller)}
							>
								Usage
							</Button>
							{#if !isOAuthConnectorCaller(caller)}
								<Button
									variant="outline"
									size="sm"
									icon={Copy}
									loading={rotatingCallerId === caller.id}
									disabled={saving ||
										(rotatingCallerId !== null &&
											rotatingCallerId !== caller.id)}
									onclick={() => rotateAndShowKey(caller)}
								>
									{caller.status === 'revoked'
										? 'Reissue and copy'
										: 'Rotate and copy'}
								</Button>
								<Button
									variant="outline"
									size="sm"
									icon={RefreshCw}
									loading={saving && editingCaller?.id === caller.id}
									disabled={saving || rotatingCallerId !== null}
									onclick={() => openEditModal(caller)}
								>
									{caller.status === 'revoked' ? 'Reissue key' : 'Edit'}
								</Button>
							{/if}
							{#if isOAuthConnectorCaller(caller) && caller.status === 'trusted'}
								<Button
									variant="outline"
									size="sm"
									icon={RefreshCw}
									disabled={saving || rotatingCallerId !== null}
									onclick={() => openEditModal(caller)}
								>
									Edit access
								</Button>
							{/if}
							{#if caller.status !== 'revoked'}
								<Button
									variant="danger"
									size="sm"
									icon={Trash2}
									class="ml-0 sm:ml-auto"
									disabled={revokingCallerId === caller.id}
									onclick={() => (pendingRevokeCaller = caller)}
								>
									Revoke
								</Button>
							{/if}
						</div>

						<div class="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
							<div class="min-w-0 space-y-2 text-xs text-muted-foreground">
								<div class="text-sm font-medium text-foreground">
									{isOAuthConnectorCaller(caller)
										? 'Connector details'
										: 'Key details'}
								</div>
								<p class="min-w-0">
									<span class="font-medium text-foreground"
										>{isOAuthConnectorCaller(caller)
											? 'Grant key:'
											: 'Caller key:'}</span
									>
									<code class="break-all">{caller.caller_key}</code>
								</p>
								{#if isOAuthConnectorCaller(caller)}
									<p>
										<span class="font-medium text-foreground">Credential:</span>
										OAuth connector grant
									</p>
								{:else}
									<p class="min-w-0">
										<span class="font-medium text-foreground">Prefix:</span>
										<code class="break-all">{caller.token_prefix}</code>
										<span class="ml-1 text-muted-foreground">
											secret shown only on generate or rotate
										</span>
									</p>
								{/if}
								<p>
									<span class="font-medium text-foreground">Access:</span>
									{accessModeLabel(caller)}
								</p>
								<p>
									<span class="font-medium text-foreground">Last used:</span>
									{formatTimestamp(caller.last_used_at)}
								</p>
							</div>

							<div class="min-w-0 space-y-2">
								<div
									class="flex items-center gap-2 text-sm font-medium text-foreground"
								>
									<Activity
										class="h-4 w-4 text-muted-foreground"
										aria-hidden="true"
									/>
									Usage
								</div>
								<div class="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-3">
									{#each USAGE_PERIODS as period (period)}
										{@const trend = usageTrend(caller, period)}
										<div
											class="min-w-0 rounded-lg border border-border bg-card/70 p-2"
										>
											<div class="text-xs font-medium text-foreground">
												{periodLabel(period)}
											</div>
											<div
												class="mt-1 font-mono text-xs tabular-nums text-muted-foreground"
											>
												{trend?.session_count ?? 0} sessions
											</div>
											<div
												class="font-mono text-xs tabular-nums text-muted-foreground"
											>
												{trend?.write_count ?? 0} writes
											</div>
										</div>
									{/each}
								</div>
								<p class="text-xs text-muted-foreground">
									{caller.usage?.total_write_count ?? 0} tracked writes,
									{caller.usage?.successful_write_count ?? 0} succeeded,
									{caller.usage?.failed_write_count ?? 0} failed
								</p>
							</div>
						</div>

						<div class="space-y-2">
							<div class="text-sm font-medium text-foreground">Recent activity</div>
							{#if caller.usage?.recent_activity?.length}
								<div class="min-w-0 space-y-2">
									{#each caller.usage.recent_activity as event (event.id)}
										<div
											class="min-w-0 rounded-lg border border-border bg-card/70 px-3 py-2"
										>
											<div
												class="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between"
											>
												<div class="min-w-0">
													<p
														class="truncate text-sm font-medium text-foreground"
													>
														{event.summary}
													</p>
													<p
														class="break-words text-xs text-muted-foreground"
													>
														{eventMetaLabel(event)}
													</p>
												</div>
												<span
													class="inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
												>
													<span
														class="h-1.5 w-1.5 shrink-0 rounded-full {activityStatusDotClass(
															event.status
														)}"
														aria-hidden="true"
													></span>
													{humanizeKey(event.status)}
												</span>
											</div>
										</div>
									{/each}
								</div>
							{:else}
								<div
									class="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground"
								>
									No tracked write activity yet. Reads and connection pings are
									reflected in usage counts as agents start sessions.
								</div>
							{/if}
						</div>

						<details class="border-t border-border pt-3">
							<summary
								class="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-foreground min-h-[44px] py-2"
							>
								<span>Project scope</span>
								<span class="text-xs font-normal text-muted-foreground">
									{scopeLabel(caller)}
								</span>
							</summary>
							{#if (caller.allowed_project_ids && caller.allowed_project_ids.length > 0) || unavailableProjectCount(caller) > 0}
								<div class="mt-2 flex flex-wrap gap-2">
									{#if caller.allowed_project_ids && caller.allowed_project_ids.length > 0}
										{#each caller.allowed_project_ids as projectId (projectId)}
											<span
												class="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground"
											>
												{projectName(projectId)}
											</span>
										{/each}
									{/if}
									{#if unavailableProjectCount(caller) > 0}
										<span class="px-2 py-1 text-xs text-warning">
											{projectCountLabel(unavailableProjectCount(caller))}
											unavailable
										</span>
									{/if}
								</div>
							{:else}
								<p class="mt-2 text-xs text-muted-foreground">
									This key can access all visible BuildOS projects.
								</p>
							{/if}
						</details>

						<details class="border-t border-border pt-3">
							<summary
								class="flex cursor-pointer list-none items-center justify-between gap-3 text-sm font-medium text-foreground min-h-[44px] py-2"
							>
								<span>Write permissions</span>
								<span
									class="font-mono text-xs font-normal tabular-nums text-muted-foreground"
								>
									{writePermissionLabels(caller).length} write op{writePermissionLabels(
										caller
									).length === 1
										? ''
										: 's'}
								</span>
							</summary>
							{#if writePermissionLabels(caller).length > 0}
								<div class="mt-2 flex flex-wrap gap-2">
									{#each writePermissionLabels(caller) as label (label)}
										<span
											class="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground"
											>{label}</span
										>
									{/each}
								</div>
							{:else}
								<p class="mt-2 text-xs text-muted-foreground">
									This key is read-only and cannot create, update, or delete
									BuildOS records.
								</p>
							{/if}
						</details>
					</div>
				</details>
			{/snippet}
			<div class="space-y-2">
				{#each activeCallers as caller (caller.id)}
					{@render callerRow(caller)}
				{/each}
				{#if activeCallers.length === 0}
					<p
						class="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground"
					>
						None of your connections were used in the last 3 months.
					</p>
				{/if}
			</div>
			{#if idleCallers.length > 0}
				<details class="group rounded-xl border border-border bg-muted/20">
					<summary class="flex cursor-pointer list-none items-start gap-3 p-3 sm:p-4">
						<ChevronDown
							class="mt-0.5 h-4 w-4 flex-shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none group-open:rotate-180"
						/>
						<span class="min-w-0">
							<span class="block text-sm font-medium text-foreground">
								{idleCallers.length}
								{idleCallers.length === 1 ? 'connection' : 'connections'} unused for
								3 months or more
							</span>
							<span class="block text-xs text-muted-foreground">
								Each one can still reach what it was given. Disconnect the ones you
								don't use.
							</span>
						</span>
					</summary>
					<div class="space-y-2 border-t border-border p-3 sm:p-4">
						<div class="flex justify-end">
							<Button
								variant="danger"
								size="sm"
								icon={Trash2}
								disabled={bulkRevoking}
								onclick={() => (pendingBulkRevoke = idleCallers)}
							>
								Disconnect all {idleCallers.length}
							</Button>
						</div>
						{#each idleCallers as caller (caller.id)}
							{@render callerRow(caller)}
						{/each}
					</div>
				</details>
			{/if}
			{#if revokedCallers.length > 0}
				<details class="group rounded-xl border border-border bg-muted/10">
					<summary
						class="flex cursor-pointer list-none items-center gap-3 p-3 text-sm text-muted-foreground sm:p-4"
					>
						<ChevronDown
							class="h-4 w-4 flex-shrink-0 transition-transform motion-reduce:transition-none group-open:rotate-180"
						/>
						{revokedCallers.length} revoked
					</summary>
					<div class="space-y-2 border-t border-border p-3 sm:p-4">
						{#each revokedCallers as caller (caller.id)}
							{@render callerRow(caller)}
						{/each}
					</div>
				</details>
			{/if}
		{/if}

		<div class="pt-2 border-t border-border">
			<a
				href="/integrations"
				class="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
			>
				Integration docs
				<ExternalLink class="w-3.5 h-3.5" />
			</a>
		</div>
	</SettingsCard>
</div>

<!-- Generate Key Modal -->
<Modal
	isOpen={showGenerateModal}
	onClose={() => {
		showGenerateModal = false;
		clearForm();
	}}
	title={editingCaller ? 'Edit and rotate agent key' : 'Generate a BuildOS key'}
	size="md"
>
	{#if showGenerateModal}
		<div class="p-4 sm:p-6 space-y-5">
			{#if editingCaller}
				<div
					class="rounded-lg border border-border bg-muted/30 p-3 text-xs text-muted-foreground"
				>
					<span class="font-medium text-foreground">Editing rotates the key.</span>
					BuildOS cannot reveal the existing secret because only the hash is stored. Save changes
					to generate a fresh key, then copy it from the next screen.
				</div>
			{/if}

			<div class="grid gap-4 sm:grid-cols-2">
				<FormField
					label="Client profile"
					labelFor="agent-provider-mode"
					uppercase={false}
					showOptional={false}
					hint="Where this key will live, so BuildOS can tailor the storage steps"
				>
					<Select
						id="agent-provider-mode"
						bind:value={selectedProfileId}
						disabled={Boolean(editingCaller)}
					>
						{#each AGENT_CLIENT_PROFILES as profile (profile.id)}
							<option value={profile.id}>{profile.label}</option>
						{/each}
					</Select>
				</FormField>

				<FormField
					label="Installation name"
					labelFor="agent-installation-name"
					required={true}
					uppercase={false}
					showOptional={false}
					hint="e.g. Claude Code on my laptop"
				>
					<TextInput
						id="agent-installation-name"
						bind:value={installationName}
						placeholder={selectedProfile.installationPlaceholder}
					/>
				</FormField>
			</div>

			{#if selectedProfile.customProvider}
				<FormField
					label="Provider ID"
					labelFor="agent-custom-provider"
					required={true}
					uppercase={false}
					showOptional={false}
					hint="Lowercase identifier, e.g. cursor, internal-agent, webhook-worker"
				>
					<TextInput
						id="agent-custom-provider"
						bind:value={customProvider}
						placeholder="internal-agent"
						disabled={Boolean(editingCaller)}
					/>
				</FormField>
			{/if}

			<div
				class="rounded-lg border border-border bg-muted/20 p-3 text-xs text-muted-foreground"
			>
				<span class="font-medium text-foreground">{selectedProfile.label}:</span>
				{selectedProfile.description}
				<span class="mt-1 block">
					Token handling: {selectedProfile.secretHandlingNote}
				</span>
			</div>

			<div class="space-y-2">
				<div class="flex items-center justify-between gap-3">
					<h4 class="text-sm font-medium text-foreground">Permissions</h4>
					<span class="text-xs text-muted-foreground">
						Project, task, document, and search reads are always included
					</span>
				</div>
				<div class="grid gap-2">
					{#each PERMISSION_BUNDLES as bundle (bundle.id)}
						{@const isActive = activeBundleId === bundle.id}
						<label
							class="flex items-start gap-3 rounded-lg border px-3 py-2 cursor-pointer transition-colors {isActive
								? 'border-accent'
								: 'border-border hover:bg-muted/50'}"
						>
							<input
								type="radio"
								name="agent-permission-bundle"
								class="mt-1 h-3.5 w-3.5 border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
								value={bundle.id}
								checked={isActive}
								onchange={() => applyBundle(bundle)}
							/>
							<div>
								<div class="text-sm font-medium text-foreground">
									{bundle.label}
								</div>
								<div class="text-xs text-muted-foreground">
									{bundle.description}
								</div>
							</div>
						</label>
					{/each}
					{#if activeBundleId === 'custom'}
						<div
							class="rounded-lg border border-dashed border-border px-3 py-2 text-xs text-muted-foreground"
						>
							Custom set, chosen under Advanced permissions below
						</div>
					{/if}
				</div>
			</div>

			<label
				class="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-muted/50"
			>
				<input
					type="checkbox"
					class="mt-0.5 h-3.5 w-3.5 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
					bind:checked={shareContacts}
				/>
				<div>
					<div class="text-sm font-medium text-foreground">Share contact details</div>
					<div class="text-xs text-muted-foreground">
						Let this agent see people's phone numbers, emails, addresses, birthdays and
						notes from your knowledge. Off by default; without it the agent sees who
						people are, not how to reach them.
					</div>
				</div>
			</label>

			<div class="space-y-2">
				<button
					type="button"
					class="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors rounded-lg motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset py-2 min-h-[44px]"
					onclick={() => (showAdvancedPermissions = !showAdvancedPermissions)}
				>
					{#if showAdvancedPermissions}
						<ChevronDown class="h-3.5 w-3.5" />
					{:else}
						<ChevronRight class="h-3.5 w-3.5" />
					{/if}
					Advanced permissions
					<span class="font-mono font-normal tabular-nums"
						>{selectedWriteOps.length} selected</span
					>
				</button>
				{#if showAdvancedPermissions}
					<div class="space-y-2 rounded-lg border border-border p-2">
						<p class="text-xs text-muted-foreground px-2">
							Fine-tune which writes the key can make. Any change here switches the
							permissions to Custom.
						</p>
						<label
							class="flex items-start gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors"
						>
							<input
								type="checkbox"
								class="mt-0.5 h-3.5 w-3.5 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
								checked={scopeMode === 'read_write'}
								onchange={() =>
									(scopeMode =
										scopeMode === 'read_write' ? 'read_only' : 'read_write')}
							/>
							<div>
								<div class="text-sm font-medium text-foreground">
									Enable write scope
								</div>
								<div class="text-xs text-muted-foreground">
									Required before choosing any write below
								</div>
							</div>
						</label>
						{#if scopeMode === 'read_write'}
							{#each WRITE_PERMISSION_OPTIONS as option (option.op)}
								<label
									class="flex items-start gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors"
								>
									<input
										type="checkbox"
										class="mt-0.5 h-3.5 w-3.5 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
										checked={selectedWriteOps.includes(option.op)}
										onchange={() => toggleWriteOp(option.op)}
									/>
									<div>
										<div class="text-sm font-medium text-foreground">
											{option.label}
										</div>
										<div class="text-xs text-muted-foreground">
											{option.description}
										</div>
									</div>
								</label>
							{/each}
						{/if}
					</div>
				{/if}
			</div>

			<div class="space-y-2">
				<h4 class="text-sm font-medium text-foreground">Project access</h4>
				<div class="grid gap-2 sm:grid-cols-2">
					<label
						class="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-muted/50"
					>
						<input
							type="radio"
							name="agent-project-scope"
							value="all_unrestricted"
							bind:group={projectScopeMode}
							onchange={pruneInheritedSelections}
							class="mt-0.5 h-3.5 w-3.5"
						/>
						<span>
							<span class="block text-sm font-medium text-foreground"
								>All standard projects</span
							>
							<span class="block text-xs text-muted-foreground"
								>Includes owned standard projects you create later. Shared and
								restricted projects still need an explicit grant.</span
							>
						</span>
					</label>
					<label
						class="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 hover:bg-muted/50"
					>
						<input
							type="radio"
							name="agent-project-scope"
							value="selected"
							bind:group={projectScopeMode}
							class="mt-0.5 h-3.5 w-3.5"
						/>
						<span>
							<span class="block text-sm font-medium text-foreground"
								>Only selected projects</span
							>
							<span class="block text-xs text-muted-foreground"
								>Keeps a fixed list. Projects created by this connector are added
								automatically.</span
							>
						</span>
					</label>
				</div>

				<div class="flex items-center justify-between gap-3 pt-1">
					<p class="text-xs text-muted-foreground">
						{projectScopeMode === 'selected'
							? 'Choose every project this connector may use.'
							: 'Optionally add shared or restricted projects explicitly.'}
					</p>
					<div class="flex items-center gap-2">
						{#if projectChoices.length > 0}
							<Button variant="ghost" size="sm" onclick={toggleAllProjects}>
								{allProjectsSelected ? 'Deselect all' : 'Select all'}
							</Button>
						{/if}
						{#if selectedProjectIds.length > 0}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => (selectedProjectIds = [])}
							>
								Clear
							</Button>
						{/if}
					</div>
				</div>

				{#if selectedModeCoversEverything}
					<div
						class="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm sm:flex-row sm:items-center sm:justify-between"
						role="status"
					>
						<span class="text-foreground">
							This freezes today's list. Projects you create later won't be visible to
							this agent.
						</span>
						<Button
							variant="secondary"
							size="sm"
							onclick={switchToAllStandardProjects}
							class="shrink-0"
						>
							Use all standard projects
						</Button>
					</div>
				{/if}

				{#if editingCaller && unavailableProjectCount(editingCaller) > 0}
					<div
						class="rounded-lg border border-warning/30 bg-warning/5 p-3 text-sm text-foreground"
					>
						{projectCountLabel(unavailableProjectCount(editingCaller))} previously scoped
						to this key are no longer available in your workspace. Rotating the key will
						keep only currently selected projects.
					</div>
				{/if}

				{#if projectChoices.length === 0}
					<div
						class="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground"
					>
						{projectScopeMode === 'all_unrestricted'
							? 'No shared or restricted projects need an explicit grant.'
							: 'No projects found. This connector will start with no project access.'}
					</div>
				{:else}
					<div
						class="grid gap-2 sm:grid-cols-2 max-h-48 overflow-y-auto rounded-lg border border-border p-2"
					>
						{#each projectChoices as project (project.id)}
							<label
								class="flex items-center gap-3 rounded-lg px-3 py-2 cursor-pointer hover:bg-muted/50 transition-colors"
							>
								<input
									type="checkbox"
									class="h-3.5 w-3.5 rounded border-border text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
									checked={selectedProjectIds.includes(project.id)}
									onchange={() => toggleProject(project.id)}
								/>
								<span class="text-sm text-foreground truncate">
									{project.name}
								</span>
							</label>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	{/if}

	{#snippet footer()}
		<div
			class="flex flex-col sm:flex-row gap-3 sm:justify-end px-4 sm:px-6 py-3 sm:py-4 border-t border-border bg-muted/30"
		>
			<Button
				variant="secondary"
				size="md"
				onclick={() => {
					showGenerateModal = false;
					clearForm();
				}}
				disabled={saving}
				class="w-full sm:w-auto"
			>
				Cancel
			</Button>
			<Button
				variant="primary"
				size="md"
				icon={Key}
				loading={saving}
				disabled={saving ||
					!installationName.trim() ||
					(Boolean(selectedProfile.customProvider) && !customProvider.trim())}
				onclick={provisionCaller}
				class="w-full sm:w-auto"
			>
				{editingCaller ? 'Save and show new key' : 'Generate key'}
			</Button>
		</div>
	{/snippet}
</Modal>

<!-- Key Created Modal -->
<Modal
	isOpen={showKeyCreatedModal}
	onClose={() => {
		showKeyCreatedModal = false;
		editingCaller = null;
	}}
	title={editingCaller ? 'Key rotated' : 'Key generated'}
	size="md"
>
	{#if showKeyCreatedModal && latestProvisioned}
		<div class="p-4 sm:p-6 space-y-4">
			<div class="flex items-start gap-3">
				<CircleCheck
					class="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground"
					aria-hidden="true"
				/>
				<div>
					<p class="text-sm font-medium text-foreground">
						{editingCaller ? 'Your updated key is ready' : 'Your new key is ready'}
					</p>
					<p class="mt-1 flex items-center gap-1.5 text-xs text-warning">
						<AlertTriangle class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
						Copy it now. This secret is shown only once.
					</p>
				</div>
			</div>

			<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
				<div class="text-sm font-medium text-foreground">Granted permissions</div>
				<div class="flex flex-wrap gap-2">
					<span
						class="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground"
					>
						{latestProvisioned.caller.scope_mode === 'read_write'
							? 'Read & write'
							: 'Read only'}
					</span>
					{#each writePermissionLabels(latestProvisioned.caller) as label (label)}
						<span
							class="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground"
							>{label}</span
						>
					{/each}
				</div>
			</div>

			<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
				<div class="text-sm font-medium text-foreground">Full BuildOS agent key</div>
				<p class="text-xs text-muted-foreground">
					Copy this now. After you close this window, BuildOS will only show the token
					prefix.
				</p>
				<div class="flex items-center gap-2">
					<code class="text-sm text-foreground break-all flex-1">
						{latestProvisioned.credentials.bearer_token}
					</code>
					<Button
						variant="primary"
						size="sm"
						icon={copiedId === 'latest-token' ? CircleCheck : Copy}
						onclick={() =>
							copyToClipboard(
								'latest-token',
								latestProvisioned!.credentials.bearer_token,
								'Key copied'
							)}
					>
						{copiedId === 'latest-token' ? 'Key copied' : 'Copy key'}
					</Button>
				</div>
			</div>

			<!-- Prominent: connect via MCP -->
			<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
				<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
					<div>
						<div class="text-sm font-medium text-foreground">
							{mcpQuickConnect(latestProvisioned, false).label}
						</div>
						<p class="mt-1 text-xs text-muted-foreground">
							{mcpQuickConnect(latestProvisioned, false).note}
						</p>
					</div>
					<div class="flex flex-wrap gap-2">
						<Button
							variant="outline"
							size="sm"
							icon={copiedId === 'mcp-quick-placeholder' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'mcp-quick-placeholder',
									mcpQuickConnect(latestProvisioned!, false).value,
									'Command copied'
								)}
						>
							{copiedId === 'mcp-quick-placeholder' ? 'Copied' : 'Copy'}
						</Button>
						{#if mcpQuickConnectIncludesSecret(latestProvisioned)}
							<Button
								variant="outline"
								size="sm"
								icon={copiedId === 'mcp-quick-key' ? CircleCheck : Copy}
								onclick={() =>
									copyToClipboard(
										'mcp-quick-key',
										mcpQuickConnect(latestProvisioned!, true).value,
										'Command with key copied'
									)}
							>
								{copiedId === 'mcp-quick-key' ? 'Copied' : 'Copy with key'}
							</Button>
						{/if}
					</div>
				</div>
				<pre
					class="overflow-x-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground whitespace-pre-wrap"><code
						>{mcpQuickConnect(latestProvisioned, false).value}</code
					></pre>
			</div>

			<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
				<div class="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
					<div>
						<div class="text-sm font-medium text-foreground">
							{bootstrapProfile(latestProvisioned).label} handoff
							<span class="ml-1 font-normal text-muted-foreground"
								>(advanced / gateway fallback)</span
							>
						</div>
						<p class="mt-1 text-xs text-muted-foreground">
							{bootstrapProfile(latestProvisioned).secretHandlingNote}
						</p>
					</div>
					<div class="flex flex-wrap gap-2">
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'agent-prompt-placeholder' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'agent-prompt-placeholder',
									agentConnectionPromptForProvisioned(latestProvisioned!, false),
									'Agent prompt copied'
								)}
						>
							{copiedId === 'agent-prompt-placeholder'
								? 'Copied'
								: 'Copy placeholder'}
						</Button>
						{#if bootstrapProfile(latestProvisioned).allowSecretPrompt}
							<Button
								variant="outline"
								size="sm"
								icon={copiedId === 'agent-prompt-with-key' ? CircleCheck : Copy}
								onclick={() =>
									copyToClipboard(
										'agent-prompt-with-key',
										agentConnectionPromptForProvisioned(
											latestProvisioned!,
											true
										),
										'Agent prompt with key copied'
									)}
							>
								{copiedId === 'agent-prompt-with-key' ? 'Copied' : 'Copy with key'}
							</Button>
						{/if}
					</div>
				</div>
				<pre
					class="overflow-x-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground whitespace-pre-wrap"><code
						>{agentConnectionPromptForProvisioned(latestProvisioned, false)}</code
					></pre>
			</div>

			<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
				<div class="flex items-center justify-between">
					<div class="text-sm font-medium text-foreground">Env configuration</div>
					<Button
						variant="ghost"
						size="sm"
						icon={copiedId === 'env-snippet' ? CircleCheck : Copy}
						onclick={() =>
							copyToClipboard(
								'env-snippet',
								envSnippet(latestProvisioned!),
								'Configuration copied'
							)}
					>
						{copiedId === 'env-snippet' ? 'Copied' : 'Copy'}
					</Button>
				</div>
				<p class="text-xs text-muted-foreground">
					Use this only in the storage location for {bootstrapProfile(latestProvisioned)
						.label}.
				</p>
				<pre
					class="overflow-x-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground whitespace-pre-wrap"><code
						>{envSnippet(latestProvisioned)}</code
					></pre>
			</div>

			{#if bootstrapUrl(latestProvisioned)}
				<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
					<div class="flex items-center justify-between">
						<div class="text-sm font-medium text-foreground">
							{bootstrapProfile(latestProvisioned).setupUrlLabel}
						</div>
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'bootstrap-url' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'bootstrap-url',
									bootstrapUrl(latestProvisioned!) ?? '',
									'Setup URL copied'
								)}
						>
							{copiedId === 'bootstrap-url' ? 'Copied' : 'Copy'}
						</Button>
					</div>
					<p class="text-xs text-muted-foreground">
						{bootstrapProfile(latestProvisioned).setupUrlDescription}
					</p>
					<pre
						class="overflow-x-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground whitespace-pre-wrap"><code
							>{bootstrapUrl(latestProvisioned)}</code
						></pre>
				</div>
			{/if}

			{#if bootstrapPrompt(latestProvisioned)}
				<div class="rounded-lg border border-border bg-muted/20 p-3 space-y-2">
					<div class="flex items-center justify-between">
						<div class="text-sm font-medium text-foreground">
							{bootstrapProfile(latestProvisioned).pastePromptLabel}
						</div>
						<Button
							variant="ghost"
							size="sm"
							icon={copiedId === 'bootstrap-prompt' ? CircleCheck : Copy}
							onclick={() =>
								copyToClipboard(
									'bootstrap-prompt',
									bootstrapPrompt(latestProvisioned!) ?? '',
									`${bootstrapProfile(latestProvisioned!).label} prompt copied`
								)}
						>
							{copiedId === 'bootstrap-prompt' ? 'Copied' : 'Copy'}
						</Button>
					</div>
					<p class="text-xs text-muted-foreground">
						This handoff tells the client to fetch the setup URL, use the
						profile-specific storage path, and then connect to BuildOS.
					</p>
					<pre
						class="overflow-x-auto rounded-lg border border-border bg-card p-3 text-xs text-foreground whitespace-pre-wrap"><code
							>{bootstrapPrompt(latestProvisioned)}</code
						></pre>
				</div>
			{/if}
		</div>
	{/if}

	{#snippet footer()}
		<div class="flex justify-end px-4 sm:px-6 py-3 sm:py-4 border-t border-border bg-muted/30">
			<Button
				variant="secondary"
				size="md"
				onclick={() => {
					showKeyCreatedModal = false;
					clearForm();
				}}
			>
				Done
			</Button>
		</div>
	{/snippet}
</Modal>

<!-- Disconnect unused connections -->
<ConfirmationModal
	isOpen={pendingBulkRevoke !== null}
	title="Disconnect unused agents?"
	confirmText="Disconnect {pendingBulkRevoke?.length ?? 0}"
	cancelText="Keep them"
	confirmVariant="danger"
	loading={bulkRevoking}
	loadingText="Disconnecting"
	icon="danger"
	onconfirm={revokeIdleCallers}
	oncancel={() => (pendingBulkRevoke = null)}
>
	{#snippet content()}
		<p class="text-sm text-muted-foreground">
			These {pendingBulkRevoke?.length ?? 0} connections haven't been used in 3 months or more.
			Each one stops working right away; you can connect a tool again any time.
		</p>
	{/snippet}
</ConfirmationModal>

<!-- Revoke Confirmation -->
<ConfirmationModal
	isOpen={pendingRevokeCaller !== null}
	title="Revoke agent key?"
	confirmText="Revoke key"
	cancelText="Keep active"
	confirmVariant="danger"
	loading={pendingRevokeCaller !== null && revokingCallerId === pendingRevokeCaller.id}
	loadingText="Revoking"
	icon="danger"
	onconfirm={revokeCaller}
	oncancel={() => (pendingRevokeCaller = null)}
>
	{#snippet content()}
		<p class="text-sm text-muted-foreground">
			{#if pendingRevokeCaller}
				Revoke the key for
				<span class="font-medium text-foreground">
					{installationDisplayName(pendingRevokeCaller)}
				</span>? The caller won't be able to reach your BuildOS agent until you generate a
				new key.
			{/if}
		</p>
	{/snippet}
</ConfirmationModal>
