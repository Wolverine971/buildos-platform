<!-- apps/web/src/lib/components/agent/AgentChatHeader.svelte -->
<!-- INKPRINT Design System: Header component with Frame texture -->
<script lang="ts">
	import {
		X,
		ExternalLink,
		ArrowLeft,
		ChevronDown,
		LoaderCircle,
		AlertTriangle,
		Download,
		FileArchive,
		MoreHorizontal,
		Link as LinkIcon,
		Share2,
		CheckCircle2,
		CircleSlash
	} from 'lucide-svelte';
	import { untrack, type Snippet } from 'svelte';
	import { cubicOut } from 'svelte/easing';
	import { dev } from '$app/environment';
	import ProjectFocusIndicator from './ProjectFocusIndicator.svelte';
	import StewardChip from './StewardChip.svelte';
	import ChatSessionAuditActions from './ChatSessionAuditActions.svelte';
	import ChatResumeLink, { copyChatResumeLink } from './ChatResumeLink.svelte';
	import ChatShareButton from './ChatShareButton.svelte';
	import type { ChatContextType, ContextUsageSnapshot } from '@buildos/shared-types';
	import type { ProjectFocus } from '$lib/types/agent-chat-enhancement';
	import type { AgentChatHeaderAction } from './agent-chat.types';
	import { formatTokensEstimate } from './agent-chat-formatters';

	interface Props {
		selectedContextType: ChatContextType | null;
		displayContextLabel: string;
		displayContextSubtitle: string;
		isStreaming: boolean;
		showBackButton: boolean;
		/** Disable Back without hiding it (e.g. while a session is loading). */
		backDisabled?: boolean;
		onBack: () => void;
		onClose?: () => void;
		/** Park the chat into the notification stack (keeps the session + any in-flight turn alive). */
		onMinimize?: () => void;
		projectId?: string;
		resolvedProjectFocus: ProjectFocus | null;
		onChangeFocus: () => void;
		onClearFocus: () => void;
		hasActiveThinkingBlock: boolean;
		currentActivity: string;
		sessionStatusLabel?: string | null;
		contextUsage?: ContextUsageSnapshot | null;
		sessionId?: string | null;
		/** Session to link/share; null until the chat has a message (an empty chat has no link). */
		linkSessionId?: string | null;
		shareActive?: boolean;
		onExportSteps?: () => void;
		canExportSteps?: boolean;
		exportableStepCount?: number;
		onExportSupportPacket?: () => void;
		canExportSupportPacket?: boolean;
		headerActions?: AgentChatHeaderAction[];
		/** Bumped each time we shift into a (new) project context — triggers the title cue. */
		contextShiftPulse?: number;
		/**
		 * Where the chat is, as a path (AgentChatPath). Stands in for the title and the focus
		 * pill: the path names the project and the one thing in it, on phones too.
		 */
		path?: Snippet;
		/** Nothing to act on yet (an empty chat): no View or Export, so the header stays quiet. */
		quiet?: boolean;
	}

	let {
		selectedContextType,
		displayContextLabel,
		displayContextSubtitle,
		isStreaming,
		showBackButton,
		backDisabled = false,
		onBack,
		onClose,
		onMinimize,
		projectId,
		resolvedProjectFocus,
		onChangeFocus,
		onClearFocus,
		hasActiveThinkingBlock,
		currentActivity,
		sessionStatusLabel = null,
		contextUsage = null,
		sessionId = null,
		linkSessionId = null,
		shareActive = true,
		onExportSteps,
		canExportSteps = false,
		exportableStepCount = 0,
		onExportSupportPacket,
		canExportSupportPacket = false,
		headerActions = [],
		contextShiftPulse = 0,
		path,
		quiet = false
	}: Props = $props();

	const isProjectContext = $derived.by(() => selectedContextType === 'project');

	// Bumped each time a chat turn finishes, so the steward chip rereads its
	// status and shows charter edits the turn made (one read per turn).
	let stewardRefreshKey = $state(0);
	let wasStreaming = false;
	$effect(() => {
		const streaming = isStreaming;
		if (wasStreaming && !streaming) untrack(() => (stewardRefreshKey += 1));
		wasStreaming = streaming;
	});

	// Mobile overflow menu — folds the secondary header actions (View / Steps /
	// Support) behind a single "..." control so the mobile header stays clean.
	let mobileMenuOpen = $state(false);
	/** Phones: Copy link and Share sit in the "…" menu, so the path keeps its room. */
	let mobileShareOpen = $state(false);
	let mobileMenuButton = $state<HTMLButtonElement | null>(null);
	let mobileMenuEl = $state<HTMLDivElement | null>(null);

	function closeMobileMenu(returnFocus = false) {
		mobileMenuOpen = false;
		if (returnFocus) mobileMenuButton?.focus();
	}

	// All interactive rows inside the menu, in DOM order — covers the conditional
	// export rows and any admin audit rows rendered by ChatSessionAuditActions.
	function mobileMenuItems(): HTMLElement[] {
		if (!mobileMenuEl) return [];
		return Array.from(
			mobileMenuEl.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')
		);
	}

	// Roving arrow-key nav + Escape, per the WAI-ARIA menu pattern. Escape is kept
	// from bubbling so it closes the menu without also closing the surrounding modal.
	function handleMobileMenuKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeMobileMenu(true);
			return;
		}
		const items = mobileMenuItems();
		if (!items.length) return;
		const current = items.indexOf(document.activeElement as HTMLElement);
		let next: number;
		switch (event.key) {
			case 'ArrowDown':
				next = current < 0 ? 0 : (current + 1) % items.length;
				break;
			case 'ArrowUp':
				next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = items.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		items[next]?.focus();
	}

	// When the menu opens, drop focus onto its first item so keyboard users land
	// inside it; closing is handled by Escape (focus returns to the trigger).
	$effect(() => {
		if (mobileMenuOpen && mobileMenuEl) {
			mobileMenuItems()[0]?.focus();
		}
	});

	// Desktop overflow menu — folds the Steps/Support export actions behind a
	// single "Export" control on sm+ (mirrors the mobile "..." menu below).
	let desktopExportMenuOpen = $state(false);
	let desktopExportMenuButton = $state<HTMLButtonElement | null>(null);
	let desktopExportMenuEl = $state<HTMLDivElement | null>(null);

	function closeDesktopExportMenu(returnFocus = false) {
		desktopExportMenuOpen = false;
		if (returnFocus) desktopExportMenuButton?.focus();
	}

	function desktopExportMenuItems(): HTMLElement[] {
		if (!desktopExportMenuEl) return [];
		return Array.from(
			desktopExportMenuEl.querySelectorAll<HTMLElement>('button:not([disabled])')
		);
	}

	function handleDesktopExportMenuKeydown(event: KeyboardEvent) {
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			closeDesktopExportMenu(true);
			return;
		}
		const items = desktopExportMenuItems();
		if (!items.length) return;
		const current = items.indexOf(document.activeElement as HTMLElement);
		let next: number;
		switch (event.key) {
			case 'ArrowDown':
				next = current < 0 ? 0 : (current + 1) % items.length;
				break;
			case 'ArrowUp':
				next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
				break;
			case 'Home':
				next = 0;
				break;
			case 'End':
				next = items.length - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		items[next]?.focus();
	}

	$effect(() => {
		if (desktopExportMenuOpen && desktopExportMenuEl) {
			desktopExportMenuItems()[0]?.focus();
		}
	});

	// Horizontal collapse for header controls: when the back button is removed
	// (e.g. once a chat is underway) it shrinks its width + the parent gap to
	// nothing instead of snapping away, so the title slides left into the
	// reclaimed space. Run in reverse it's the minimize button's entrance, so it
	// grows in rather than popping into the right-hand cluster.
	function collapseX(node: HTMLElement, { duration = 220 } = {}) {
		const width = node.offsetWidth;
		// Read the parent's real gap (gap-2 on the left group, gap-1.5 sm:gap-2
		// on the right cluster) so the neighbors don't jump at either end.
		const parentGap = node.parentElement
			? Number.parseFloat(getComputedStyle(node.parentElement).columnGap)
			: Number.NaN;
		const gap = Number.isFinite(parentGap) ? parentGap : 8;
		const marginSide = node.nextElementSibling ? 'margin-right' : 'margin-left';
		const reduceMotion =
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		return {
			duration: reduceMotion ? 0 : duration,
			easing: cubicOut,
			// overflow lives in the keyframes, so it clips only while animating
			// and never clips the button's focus ring at rest.
			css: (t: number) => `
				overflow: hidden;
				width: ${t * width}px;
				${marginSide}: ${(t - 1) * gap}px;
				opacity: ${t};
				transform: scale(${0.9 + 0.1 * t});
			`
		};
	}

	// Determine project URL based on context
	const projectUrl = $derived(projectId ? `/projects/${projectId}` : null);
	const exportStepsTitle = $derived.by(() => {
		if (!canExportSteps) return 'No agent steps to export yet';
		if (exportableStepCount <= 0) return 'Export chat transcript';
		const noun = exportableStepCount === 1 ? 'step' : 'steps';
		return `Export agent steps (${exportableStepCount} ${noun} logged)`;
	});
	const exportSupportPacketTitle = $derived.by(() => {
		if (!canExportSupportPacket) return 'No chat data to export yet';
		return 'Export support packet';
	});

	// Whether the mobile "..." menu has anything to show (its admin audit rows are
	// gated inside ChatSessionAuditActions, so they don't count here).
	const hasMobileOverflowItems = $derived(
		Boolean(
			linkSessionId ||
				headerActions.length ||
				(isProjectContext && projectUrl) ||
				onExportSteps ||
				onExportSupportPacket
		)
	);

	function headerActionClass(action: AgentChatHeaderAction): string {
		if (action.intent === 'primary') {
			return 'border-success/40 bg-success/10 text-success hover:border-success hover:bg-success/15 hover:text-success';
		}
		if (action.intent === 'danger') {
			return 'border-destructive/30 bg-destructive/10 text-destructive hover:border-destructive hover:bg-destructive/15 hover:text-destructive';
		}
		return 'border-border bg-card text-muted-foreground hover:border-accent hover:text-accent';
	}

	function headerMenuActionClass(action: AgentChatHeaderAction): string {
		if (action.intent === 'primary') {
			return 'text-success hover:bg-success/10 hover:text-success focus-visible:bg-success/10 focus-visible:text-success';
		}
		if (action.intent === 'danger') {
			return 'text-destructive hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive';
		}
		return 'text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground';
	}

	const contextUsageCounter = $derived.by(() => {
		if (!dev || !contextUsage) {
			return null;
		}

		const estimatedLabel = formatTokensEstimate(contextUsage.estimatedTokens);
		const budgetLabel = formatTokensEstimate(contextUsage.tokenBudget);
		const tokensOverBudget = Math.max(
			contextUsage.estimatedTokens - contextUsage.tokenBudget,
			0
		);

		return {
			label: `${estimatedLabel} / ${budgetLabel} tok`,
			title:
				contextUsage.status === 'over_budget'
					? `${contextUsage.estimatedTokens.toLocaleString()} estimated tokens of ${contextUsage.tokenBudget.toLocaleString()} budget (${tokensOverBudget.toLocaleString()} over budget)`
					: `${contextUsage.estimatedTokens.toLocaleString()} estimated tokens of ${contextUsage.tokenBudget.toLocaleString()} budget (${contextUsage.tokensRemaining.toLocaleString()} left, ${contextUsage.usagePercent}% used)`,
			showWarningIcon: contextUsage.status !== 'ok',
			className:
				contextUsage.status === 'over_budget'
					? 'border-destructive/30 bg-destructive/10 text-destructive'
					: contextUsage.status === 'near_limit'
						? 'border-warning/30 bg-warning/10 text-warning'
						: 'border-border bg-muted text-muted-foreground'
		};
	});
</script>

<!--
	Export menu rows shared verbatim by the desktop "Export" menu and the mobile
	"..." menu; the only difference is which menu-close handler runs on click.
-->
{#snippet exportMenuRows(closeMenu: () => void)}
	{#if onExportSteps}
		<button
			type="button"
			onclick={() => {
				closeMenu();
				onExportSteps?.();
			}}
			disabled={!canExportSteps}
			class="flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
			role="menuitem"
			title={exportStepsTitle}
		>
			<Download class="h-3.5 w-3.5 shrink-0" />
			<span>Export steps</span>
		</button>
	{/if}

	{#if onExportSupportPacket}
		<button
			type="button"
			onclick={() => {
				closeMenu();
				onExportSupportPacket?.();
			}}
			disabled={!canExportSupportPacket}
			class="flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50"
			role="menuitem"
			title={exportSupportPacketTitle}
		>
			<FileArchive class="h-3.5 w-3.5 shrink-0" />
			<span>Export support packet</span>
		</button>
	{/if}
{/snippet}

<!-- INKPRINT compact header: fixed 48px height with Frame texture for structural hierarchy -->
<div class="flex h-12 items-center gap-2 px-3 sm:px-4 tx tx-frame tx-weak">
	<!-- Back button with INKPRINT outline style. Collapses away (width + gap) once
	     the chat is underway so it never lingers as dead space. -->
	{#if showBackButton}
		<div class="shrink-0 overflow-hidden" out:collapseX>
			<button
				type="button"
				class="inline-flex h-11 w-11 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onclick={onBack}
				disabled={isStreaming || backDisabled}
				aria-disabled={isStreaming || backDisabled ? 'true' : undefined}
				aria-label="Go back"
				title={path ? 'Up one step' : undefined}
			>
				<ArrowLeft class="h-4 w-4" />
			</button>
		</div>
	{/if}

	<!-- Title & Focus Section -->
	<div class="flex min-w-0 flex-1 items-center gap-2">
		{#if path}
			{@render path()}
			{#if isProjectContext && projectId}
				<StewardChip
					{projectId}
					projectName={resolvedProjectFocus?.projectName ?? displayContextLabel}
					refreshKey={stewardRefreshKey}
				/>
			{/if}
		{:else if selectedContextType}
			{#key contextShiftPulse}
				<h2
					class="agent-context-title truncate text-sm font-semibold text-foreground {contextShiftPulse >
					0
						? 'agent-context-title--shifted'
						: ''}"
				>
					{displayContextLabel}
				</h2>
			{/key}
			{#if isProjectContext && projectId}
				<StewardChip
					{projectId}
					projectName={displayContextLabel}
					refreshKey={stewardRefreshKey}
				/>
			{/if}
		{:else}
			<!-- BuildOS with accent color -->
			<h2 class="inline-flex items-baseline gap-[0.05em] text-sm font-bold tracking-tight">
				<span class="text-foreground">Build</span>
				<span class="text-accent">OS</span>
				<span class="ml-1 text-sm font-semibold text-foreground">Assistant</span>
			</h2>
		{/if}

		{#if path}
			<!-- the path names the focus -->
		{:else if selectedContextType}
			{#if resolvedProjectFocus}
				<span class="hidden text-muted-foreground sm:inline">•</span>
				<!-- Hide project-wide indicator on mobile to give more room for project title -->
				<span
					class={resolvedProjectFocus.focusType === 'project-wide'
						? 'hidden sm:inline-flex'
						: 'inline-flex'}
				>
					<ProjectFocusIndicator
						focus={resolvedProjectFocus}
						{onChangeFocus}
						{onClearFocus}
					/>
				</span>
			{:else if displayContextSubtitle}
				<span class="hidden text-muted-foreground sm:inline">•</span>
				<span class="hidden truncate text-xs text-muted-foreground sm:inline">
					{displayContextSubtitle}
				</span>
			{/if}
		{:else if displayContextSubtitle}
			<span class="hidden text-muted-foreground sm:inline">•</span>
			<span class="hidden truncate text-xs text-muted-foreground sm:inline">
				{displayContextSubtitle}
			</span>
		{/if}
	</div>

	<!-- Right side: Status pills, Project link, Close button -->
	<div class="flex shrink-0 items-center gap-1.5 sm:gap-2">
		{#if linkSessionId}
			<!-- Buttons from sm up; on phones they are rows in the "…" menu -->
			<div class="hidden items-center gap-1.5 sm:flex sm:gap-2">
				<ChatResumeLink sessionId={linkSessionId} />
				<ChatShareButton sessionId={linkSessionId} active={shareActive} />
			</div>
			<ChatShareButton
				sessionId={linkSessionId}
				active={shareActive}
				button={false}
				bind:open={mobileShareOpen}
			/>
		{/if}
		<!-- INKPRINT status pills with micro-label styling -->
		<!-- On mobile: show only spinner (when loading) and activity dot to prevent overflow -->
		<!-- On sm+: show full text-based pills -->
		{#if sessionStatusLabel || contextUsageCounter || (currentActivity && !hasActiveThinkingBlock)}
			<div
				class={[
					'items-center gap-1.5 sm:flex sm:gap-2',
					sessionStatusLabel || (currentActivity && !hasActiveThinkingBlock)
						? 'flex'
						: 'hidden'
				]}
			>
				{#if sessionStatusLabel}
					<!-- Mobile: spinner only. sm+: spinner + text -->
					<span
						class="inline-flex h-7 items-center gap-1.5 rounded-lg border border-border bg-muted px-1.5 sm:px-2.5 micro-label font-semibold text-muted-foreground"
						title={sessionStatusLabel}
					>
						<LoaderCircle class="h-3 w-3 animate-spin motion-reduce:animate-none" />
						<span class="hidden sm:inline">{sessionStatusLabel}</span>
					</span>
				{/if}

				{#if contextUsageCounter}
					<span
						class={`hidden h-7 items-center gap-1 rounded-lg border px-2.5 text-2xs font-semibold sm:inline-flex ${contextUsageCounter.className}`}
						title={contextUsageCounter.title}
					>
						{#if contextUsageCounter.showWarningIcon}
							<AlertTriangle class="h-3 w-3" />
						{/if}
						<span class="font-mono">{contextUsageCounter.label}</span>
					</span>
				{/if}

				{#if currentActivity && !hasActiveThinkingBlock}
					<span
						class="inline-flex h-4 w-4 items-center justify-center"
						title={currentActivity}
					>
						<span
							class="h-1.5 w-1.5 animate-status-pulse rounded-full bg-success motion-reduce:animate-none"
						></span>
					</span>
				{/if}
			</div>
		{/if}

		<!-- Secondary actions: full buttons on sm+, folded into the mobile "..." menu below -->
		{#each headerActions as action (action.id)}
			<button
				type="button"
				onclick={() => void action.onClick()}
				disabled={action.disabled || action.loading}
				class={`hidden sm:flex h-7 items-center justify-center gap-2 rounded-lg border px-2.5 micro-label font-semibold shadow-ink touch-manipulation pressable focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${headerActionClass(action)}`}
				title={action.title ?? action.label}
				aria-label={action.title ?? action.label}
			>
				{#if action.loading}
					<LoaderCircle
						class="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
					/>
				{:else if action.intent === 'danger'}
					<CircleSlash class="h-3.5 w-3.5 shrink-0" />
				{:else}
					<CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
				{/if}
				<span>{action.label}</span>
			</button>
		{/each}

		<!-- INKPRINT project link button -->
		{#if isProjectContext && projectUrl && !quiet}
			<a
				href={projectUrl}
				target="_blank"
				rel="noopener noreferrer"
				class="hidden sm:flex h-7 items-center justify-center gap-2 rounded-lg border border-border bg-card px-2.5 micro-label font-semibold text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				title="Open project in new tab"
			>
				<ExternalLink class="h-3.5 w-3.5 shrink-0" />
				<span>View</span>
			</a>
		{/if}

		<!-- Admin audit logs stay visible; audit downloads live under the unified Export menu. -->
		<ChatSessionAuditActions {sessionId} variant="desktop" includeExports={false} />

		{#if (onExportSteps || onExportSupportPacket) && !quiet}
			<div class="relative hidden sm:block">
				<button
					bind:this={desktopExportMenuButton}
					type="button"
					onclick={() =>
						desktopExportMenuOpen
							? closeDesktopExportMenu()
							: (desktopExportMenuOpen = true)}
					class="flex h-7 items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2.5 micro-label font-semibold text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-haspopup="menu"
					aria-expanded={desktopExportMenuOpen}
				>
					<Download class="h-3.5 w-3.5 shrink-0" />
					<span>Export</span>
					<ChevronDown class="h-3.5 w-3.5 shrink-0" />
				</button>

				{#if desktopExportMenuOpen}
					<!-- Click-away backdrop -->
					<button
						type="button"
						class="fixed inset-0 z-40 cursor-default"
						aria-label="Close export menu"
						tabindex="-1"
						onclick={() => closeDesktopExportMenu()}
					></button>
					<div
						bind:this={desktopExportMenuEl}
						class="absolute right-0 top-[calc(100%+0.35rem)] z-50 min-w-52 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-ink tx tx-frame tx-weak"
						role="menu"
						tabindex="-1"
						onkeydown={handleDesktopExportMenuKeydown}
					>
						{@render exportMenuRows(closeDesktopExportMenu)}

						<ChatSessionAuditActions
							{sessionId}
							variant="menu"
							includeLogs={false}
							showTopDivider={true}
							onItemClick={() => closeDesktopExportMenu()}
						/>
					</div>
				{/if}
			</div>
		{/if}

		<!-- Mobile-only unified overflow menu -->
		{#if hasMobileOverflowItems || sessionId}
			<div class="relative sm:hidden">
				<button
					bind:this={mobileMenuButton}
					type="button"
					onclick={() => (mobileMenuOpen ? closeMobileMenu() : (mobileMenuOpen = true))}
					class="flex h-11 w-11 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-label="More actions"
					aria-haspopup="menu"
					aria-expanded={mobileMenuOpen}
				>
					<MoreHorizontal class="h-4 w-4" />
				</button>

				{#if mobileMenuOpen}
					<!-- Click-away backdrop -->
					<button
						type="button"
						class="fixed inset-0 z-40 cursor-default"
						aria-label="Close actions menu"
						tabindex="-1"
						onclick={() => closeMobileMenu()}
					></button>
					<div
						bind:this={mobileMenuEl}
						class="absolute right-0 top-[calc(100%+0.35rem)] z-50 min-w-52 overflow-hidden rounded-lg border border-border bg-card py-1 shadow-ink tx tx-frame tx-weak"
						role="menu"
						tabindex="-1"
						onkeydown={handleMobileMenuKeydown}
					>
						{#if linkSessionId}
							{@const sessionForLink = linkSessionId}
							<button
								type="button"
								class="flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none"
								role="menuitem"
								onclick={() => {
									mobileMenuOpen = false;
									void copyChatResumeLink(sessionForLink);
								}}
							>
								<LinkIcon class="h-3.5 w-3.5 shrink-0" />
								<span>Copy link</span>
							</button>
							<button
								type="button"
								class="flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none"
								role="menuitem"
								onclick={() => {
									mobileMenuOpen = false;
									mobileShareOpen = true;
								}}
							>
								<Share2 class="h-3.5 w-3.5 shrink-0" />
								<span>Share chat</span>
							</button>
						{/if}
						{#if isProjectContext && projectUrl}
							<a
								href={projectUrl}
								target="_blank"
								rel="noopener noreferrer"
								class="flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground focus-visible:outline-none"
								role="menuitem"
								onclick={() => (mobileMenuOpen = false)}
							>
								<ExternalLink class="h-3.5 w-3.5 shrink-0" />
								<span>View project</span>
							</a>
						{/if}

						{#each headerActions as action (action.id)}
							<button
								type="button"
								onclick={() => {
									mobileMenuOpen = false;
									void action.onClick();
								}}
								disabled={action.disabled || action.loading}
								class={`flex w-full items-center gap-2 px-3 py-2 text-left micro-label font-semibold transition-colors focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${headerMenuActionClass(action)}`}
								role="menuitem"
								title={action.title ?? action.label}
							>
								{#if action.loading}
									<LoaderCircle
										class="h-3.5 w-3.5 shrink-0 animate-spin motion-reduce:animate-none"
									/>
								{:else if action.intent === 'danger'}
									<CircleSlash class="h-3.5 w-3.5 shrink-0" />
								{:else}
									<CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
								{/if}
								<span>{action.label}</span>
							</button>
						{/each}

						{@render exportMenuRows(() => (mobileMenuOpen = false))}

						<!-- Admin audit rows (render nothing for non-admins) -->
						<ChatSessionAuditActions
							{sessionId}
							variant="menu"
							onItemClick={() => (mobileMenuOpen = false)}
						/>
					</div>
				{/if}
			</div>
		{/if}

		<!-- INKPRINT minimize button — parks the chat into the notification stack.
		     Grows in (and collapses out) like the back button, so the cluster never
		     jumps when the first message makes the chat minimizable. -->
		{#if onMinimize}
			<div class="shrink-0" transition:collapseX>
				<button
					type="button"
					onclick={onMinimize}
					class="flex h-11 w-11 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-accent/50 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-label="Minimize chat"
					title="Minimize — keeps working in the background"
				>
					<ChevronDown class="h-4 w-4" />
				</button>
			</div>
		{/if}

		<!-- INKPRINT close button -->
		{#if onClose}
			<button
				type="button"
				onclick={onClose}
				class="flex h-11 w-11 sm:h-7 sm:w-7 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-ink touch-manipulation pressable hover:border-destructive/50 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label="Close modal"
			>
				<X class="h-4 w-4" />
			</button>
		{/if}
	</div>
</div>

<style>
	/* One crisp state cue; the keyed title replays it only after an actual context shift. */
	.agent-context-title--shifted {
		transform-origin: left center;
		animation: agent-context-shift 180ms cubic-bezier(0.23, 1, 0.32, 1);
	}

	@keyframes agent-context-shift {
		from {
			opacity: 0;
			transform: translateY(2px) scale(0.97);
		}
		to {
			opacity: 1;
			transform: translateY(0) scale(1);
		}
	}

	@keyframes agent-context-shift-fade {
		from {
			opacity: 0.35;
		}
		to {
			opacity: 1;
		}
	}

	/* Keep the state cue for reduced motion, but remove positional movement. */
	@media (prefers-reduced-motion: reduce) {
		.agent-context-title--shifted {
			transform: none;
			animation: agent-context-shift-fade 120ms cubic-bezier(0.23, 1, 0.32, 1);
		}
	}
</style>
