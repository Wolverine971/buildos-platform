// apps/web/src/lib/components/live-work/live-work.svelte.ts
//
// Keeps "what is happening right now" fresh for a screen: all the viewer's
// projects (the Projects page) or one project (its header). Reads
// GET /api/live-work on a timer that speeds up while something is live, stops
// while the tab is hidden, and catches up the moment it is shown again.
import { EMPTY_LIVE_WORK_PROJECT } from '$lib/types/live-work';
import type { LiveWorkCard, LiveWorkPayload, LiveWorkProject } from '$lib/types/live-work';

const LIVE_STATES = new Set<LiveWorkCard['state']>([
	'here',
	'working',
	'needs_you',
	'waiting',
	'lost_contact'
]);

/** A card that is happening now, as opposed to finished in the last hour. */
export function isLiveCard(card: LiveWorkCard): boolean {
	return LIVE_STATES.has(card.state);
}

/** "now", "20s ago", "4m ago", "2h ago". */
export function agoShort(value: string | null, now: number): string {
	const at = value ? Date.parse(value) : Number.NaN;
	if (!Number.isFinite(at)) return '';
	const seconds = Math.max(0, Math.round((now - at) / 1000));
	if (seconds < 10) return 'now';
	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes}m ago`;
	return `${Math.round(minutes / 60)}h ago`;
}

/** "in 5m", "in 3h", "in 2d": how soon a scheduled job runs. */
export function inShort(value: string | null, now: number): string {
	const at = value ? Date.parse(value) : Number.NaN;
	if (!Number.isFinite(at)) return '';
	const minutes = Math.max(0, Math.round((at - now) / 60_000));
	if (minutes < 1) return 'now';
	if (minutes < 60) return `in ${minutes}m`;
	const hours = Math.round(minutes / 60);
	if (hours < 36) return `in ${hours}h`;
	return `in ${Math.round(hours / 24)}d`;
}

export type LiveWorkTotals = { working: number; needsYou: number; people: number };

/** Agents count toward "working" in these states (as on the server). */
const WORKING_STATES = new Set<LiveWorkCard['state']>(['working', 'waiting', 'lost_contact']);

/** One agent, wherever it is working right now: one line on the Projects page. */
export interface LiveAgent {
	key: string;
	/** Its freshest card: who, what it is doing, how to open it. */
	card: LiveWorkCard;
	/** Every project it is working in, freshest first. */
	projectIds: string[];
	needsYou: boolean;
}

/**
 * Live agents across all projects, the same agent once however many projects it is in
 * ("Phil's Claude in 2 projects"). Needs you first, then yours, then freshest.
 */
export function liveAgents(projects: Record<string, LiveWorkProject>): LiveAgent[] {
	const byKey = new Map<string, LiveAgent>();
	const seen = (card: LiveWorkCard) => (card.lastSeenAt ? Date.parse(card.lastSeenAt) : 0) || 0;
	for (const [projectId, project] of Object.entries(projects)) {
		for (const card of project.cards) {
			if (card.kind === 'person' || card.kind === 'change') continue;
			if (card.state !== 'needs_you' && !WORKING_STATES.has(card.state)) continue;
			const key = card.agentKey ?? card.id;
			const agent = byKey.get(key);
			if (!agent) {
				byKey.set(key, {
					key,
					card,
					projectIds: [projectId],
					needsYou: card.state === 'needs_you'
				});
				continue;
			}
			if (!agent.projectIds.includes(projectId)) agent.projectIds.push(projectId);
			if (card.state === 'needs_you') agent.needsYou = true;
			if (seen(card) > seen(agent.card)) {
				agent.card = card;
				agent.projectIds = [
					projectId,
					...agent.projectIds.filter((id) => id !== projectId)
				];
			}
		}
	}
	return [...byKey.values()].sort((a, b) => {
		if (a.needsYou !== b.needsYou) return a.needsYou ? -1 : 1;
		if (a.card.mine !== b.card.mine) return a.card.mine ? -1 : 1;
		return seen(b.card) - seen(a.card);
	});
}

export function createLiveWork(options: {
	/** One project, with its recently finished work. All projects when left out. */
	projectId?: string;
	/** Refresh gap while something is live. */
	busyMs: number;
	/** Refresh gap while nothing is. */
	idleMs: number;
}) {
	let payload = $state.raw<LiveWorkPayload | null>(null);
	/** Ticks so "20s ago" keeps counting between reads. */
	let now = $state(Date.now());
	let lastBody = '';
	let running = false;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let controller: AbortController | null = null;

	const url = options.projectId
		? `/api/live-work?project=${encodeURIComponent(options.projectId)}&recent=1`
		: '/api/live-work';

	const anyLive = () =>
		(payload?.personal?.length ?? 0) > 0 ||
		Object.values(payload?.projects ?? {}).some((project) => project.cards.some(isLiveCard));

	async function read(): Promise<void> {
		controller?.abort();
		const mine = (controller = new AbortController());
		try {
			const response = await fetch(url, { signal: mine.signal });
			const body = await response.json().catch(() => null);
			if (mine.signal.aborted) return;
			const live = response.ok && body?.success ? (body.data?.live as LiveWorkPayload) : null;
			if (!live) return;
			// `at` changes on every read; only swap the payload when its content did, so
			// rows and tiles keep their elements and nothing flickers.
			const { at: _at, ...rest } = live;
			const text = JSON.stringify(rest);
			if (text !== lastBody) {
				lastBody = text;
				payload = live;
			}
			now = Date.now();
		} catch {
			// A missed read is fine: the next tick tries again.
		}
	}

	function schedule(): void {
		if (timer) clearTimeout(timer);
		if (!running || document.visibilityState === 'hidden') return;
		timer = setTimeout(
			async () => {
				await read();
				schedule();
			},
			anyLive() ? options.busyMs : options.idleMs
		);
	}

	async function refresh(): Promise<void> {
		await read();
		schedule();
	}

	function onVisibility(): void {
		if (document.visibilityState === 'hidden') {
			if (timer) clearTimeout(timer);
			return;
		}
		void refresh();
	}

	return {
		get payload() {
			return payload;
		},
		get now() {
			return now;
		},
		get hidden() {
			return payload?.hidden ?? false;
		},
		project(id: string): LiveWorkProject {
			return payload?.projects[id] ?? EMPTY_LIVE_WORK_PROJECT;
		},
		isShared(id: string): boolean {
			return payload?.shared.includes(id) ?? false;
		},
		get totals(): LiveWorkTotals {
			const people = new Set<string>();
			let needsYou = 0;
			for (const project of Object.values(payload?.projects ?? {})) {
				needsYou += project.needsYou;
				for (const person of project.people) people.add(person.actorId);
			}
			// The same agent in two projects is one agent working, not two.
			const working = liveAgents(payload?.projects ?? {}).filter(
				(agent) => !agent.needsYou
			).length;
			return { working, needsYou, people: people.size };
		},
		/** Every agent working right now, each once (see liveAgents). */
		get agents(): LiveAgent[] {
			return liveAgents(payload?.projects ?? {});
		},
		refresh,
		/** Whether teammates can see when the viewer is in a project. */
		async setHidden(hidden: boolean): Promise<boolean> {
			try {
				const response = await fetch('/api/live-work', {
					method: 'PATCH',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ hidden })
				});
				if (!response.ok) return false;
				if (payload) payload = { ...payload, hidden };
				lastBody = '';
				return true;
			} catch {
				return false;
			}
		},
		/** Call from an effect; returns the cleanup. */
		start(): () => void {
			running = true;
			document.addEventListener('visibilitychange', onVisibility);
			const tick = setInterval(() => (now = Date.now()), 10_000);
			void refresh();
			return () => {
				running = false;
				if (timer) clearTimeout(timer);
				clearInterval(tick);
				controller?.abort();
				document.removeEventListener('visibilitychange', onVisibility);
			};
		}
	};
}

export type LiveWork = ReturnType<typeof createLiveWork>;
